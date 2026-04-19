import path from 'path';
import PQueue from 'p-queue';
import { config } from '../config/index';
import { logger } from '../utils/logger';
import { createWorkspace, destroyWorkspace } from '../utils/workspace';
import { claimNextTask, updateTask, getTaskById, appendManyLogs } from '../repositories/task.repository';
import { getRepoConfig } from '../repositories/repoConfig.repository';
import { appendTaskLog, markTaskDone, markTaskFailed } from './task.service';
import { cloneRepo, createBranch, getCurrentBranch, getLatestCommitSha, isWorkingTreeClean, countNewCommits, pushBranch, fetchOrigin } from './git.service';
import { executeClaudeCode, parseClaudeOutcome, OnClaudeLine } from './claude.service';
import { runFullValidation } from './validation.service';
import { createPullRequest, buildPrBody } from './github.service';
import { TaskDocument } from '../models/task.model';

/** Concurrency-limited queue for task execution */
const queue = new PQueue({ concurrency: config.worker.maxConcurrent });

/**
 * Called by the scheduler on every tick.
 * Claims and enqueues one task per call, respecting the queue's concurrency limit.
 */
export async function triggerNextTask(): Promise<void> {
  if (queue.size >= config.worker.maxConcurrent) {
    logger.debug('Worker queue full, skipping tick');
    return;
  }

  const task = await claimNextTask();
  if (!task) {
    logger.debug('No pending tasks found');
    return;
  }

  const taskId = task._id.toString();
  logger.info('Task claimed, enqueuing', { taskId, repo: task.repo });

  queue.add(() => processTask(task)).catch((err) => {
    logger.error('Unhandled error in queue', { taskId, err });
  });
}

/**
 * Full lifecycle of a single task:
 * claim → workspace → clone → claude → validate → git-check → push → PR → done
 */
async function processTask(task: TaskDocument): Promise<void> {
  const taskId = task._id.toString();
  let workspaceDir: string | null = null;

  const log = async (
    level: 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => {
    logger.log(level, `[task:${taskId}] ${message}`, meta ?? {});
    await appendTaskLog(taskId, level, message, meta);
  };

  try {
    await log('info', `Processing task: ${task.title}`, { repo: task.repo });

    // ── 1. Load repo config ──────────────────────────────────────────────────
    const repoConfig = await getRepoConfig(task.repo);
    if (!repoConfig) {
      throw new Error(
        `No repo config found for "${task.repo}". Register it via POST /repos/config first.`,
      );
    }

    // ── 2. Isolated workspace ────────────────────────────────────────────────
    workspaceDir = await createWorkspace(taskId);
    await log('info', 'Workspace created', { workspaceDir });

    // ── 3. Clone repository ──────────────────────────────────────────────────
    const repoDir = path.join(workspaceDir, 'repo');
    await cloneRepo(task.repo, repoDir);
    await log('info', 'Repository cloned');

    // ── 4. Pre-create task branch (fix: Claude must never run on main) ────────
    // The branch is created here, before Claude runs, so the prompt can tell
    // Claude "you are already on branch X" — eliminating the risk of Claude
    // forgetting to switch or switching back to main.
    const taskBranch = `task/${taskId}`;
    await createBranch(repoDir, taskBranch);
    await log('info', `Branch created: ${taskBranch}`);

    // ── 5. Execute Claude Code ───────────────────────────────────────────────
    // Lines are buffered in memory and flushed to MongoDB every 3 seconds or
    // every 15 lines, whichever comes first. This keeps MongoDB write volume
    // low while still giving near-real-time visibility via GET /admin/tasks/:id/stream.
    const claudeLineBuffer: Array<{ timestamp: Date; level: 'info'; message: string }> = [];
    let claudeFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushClaudeBuffer = (): void => {
      if (claudeLineBuffer.length === 0) return;
      const entries = claudeLineBuffer.splice(0);
      appendManyLogs(taskId, entries).catch((err) =>
        logger.warn('Failed to flush Claude line buffer', { taskId, err }),
      );
    };

    const onClaudeLine: OnClaudeLine = (line) => {
      logger.info(`[claude:${taskId}] ${line}`);
      claudeLineBuffer.push({ timestamp: new Date(), level: 'info', message: `[claude] ${line}` });
      if (claudeLineBuffer.length >= 15) {
        if (claudeFlushTimer) { clearTimeout(claudeFlushTimer); claudeFlushTimer = null; }
        flushClaudeBuffer();
      } else if (!claudeFlushTimer) {
        claudeFlushTimer = setTimeout(() => { claudeFlushTimer = null; flushClaudeBuffer(); }, 3_000);
      }
    };

    const claudeResult = await executeClaudeCode(
      repoDir,
      {
        taskId,
        branchName: taskBranch,
        title: task.title,
        description: task.description,
        repo: task.repo,
        claudeConfigPath: repoConfig.claudeConfigPath,
      },
      onClaudeLine,
    );

    // Final flush — capture any lines still buffered when Claude exits
    if (claudeFlushTimer) { clearTimeout(claudeFlushTimer); claudeFlushTimer = null; }
    flushClaudeBuffer();

    await log('info', 'Claude Code execution finished', {
      exitCode: claudeResult.exitCode,
      stdoutTail: claudeResult.stdout.slice(-1000),
    });

    // Claude CLI error = non-zero exit
    if (claudeResult.exitCode !== 0) {
      throw new Error(
        `Claude Code exited with code ${claudeResult.exitCode}. stderr: ${claudeResult.stderr.slice(-500)}`,
      );
    }

    // Parse outcome from Claude's printed output
    const outcome = parseClaudeOutcome(claudeResult.stdout);
    if (!outcome.success) {
      throw new Error(`Claude reported task failure: ${outcome.reason ?? 'unknown reason'}`);
    }

    // ── 6. Git state validation ──────────────────────────────────────────────
    await fetchOrigin(repoDir);

    // Confirm Claude did not switch away from the pre-created branch
    const currentBranch = await getCurrentBranch(repoDir);
    if (currentBranch !== taskBranch) {
      throw new Error(
        `Expected branch "${taskBranch}" but found "${currentBranch}" after Claude execution. ` +
        `Claude must not switch branches during task execution.`,
      );
    }

    const newCommits = await countNewCommits(repoDir, repoConfig.baseBranch);
    if (newCommits === 0) {
      throw new Error('Claude produced no new commits. Task may not have been implemented.');
    }

    const isClean = await isWorkingTreeClean(repoDir);
    if (!isClean) {
      throw new Error(
        'Working tree is dirty after Claude execution. Uncommitted changes remain.',
      );
    }

    await log('info', 'Git validation passed', { branch: taskBranch, newCommits });

    // ── 7. Run validations (install → lint → test) ───────────────────────────
    const validationResults = await runFullValidation(
      repoDir,
      repoConfig.lintCommand,
      repoConfig.testCommand,
    );

    for (const result of validationResults) {
      await log(result.success ? 'info' : 'error', `Validation step: ${result.step}`, {
        success: result.success,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        stderr: result.stderr.slice(-500),
      });
    }

    const failedStep = validationResults.find((r) => !r.success);
    if (failedStep) {
      throw new Error(
        `Validation failed at step "${failedStep.step}" (exit ${failedStep.exitCode}).\n${failedStep.stderr.slice(-1000)}`,
      );
    }

    // ── 8. Push branch ───────────────────────────────────────────────────────
    await pushBranch(repoDir, taskBranch);
    await log('info', `Branch pushed: ${taskBranch}`);

    const commitSha = await getLatestCommitSha(repoDir);

    // ── 9. Create Pull Request (idempotent — returns existing PR if already open) ──
    const validationSummary = validationResults
      .map((r) => `${r.step}: ${r.success ? '✓ passed' : '✗ failed'} (${r.durationMs}ms)`)
      .join('\n');

    const pr = await createPullRequest({
      repo: task.repo,
      title: task.title,
      body: buildPrBody(task.title, task.description, taskId, validationSummary),
      headBranch: taskBranch,
      baseBranch: repoConfig.baseBranch,
    });

    await log('info', `Pull request created: ${pr.url}`, { prNumber: pr.number });

    // ── 10. Mark done ─────────────────────────────────────────────────────────
    await markTaskDone(taskId, { prUrl: pr.url, commitSha, branch: taskBranch });
    logger.info('Task completed successfully', { taskId, prUrl: pr.url });

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Task failed', { taskId, error: message });

    await markTaskFailed(taskId, message);

    // If still under maxAttempts, reschedule for retry after a 60-second back-off
    const updatedTask = await getTaskById(taskId);
    if (updatedTask && updatedTask.attempts < updatedTask.maxAttempts) {
      await updateTask(taskId, {
        $set: { status: 'pending', scheduledAt: new Date(Date.now() + 60_000) },
      });
      logger.info('Task rescheduled for retry', {
        taskId,
        attempts: updatedTask.attempts,
        maxAttempts: updatedTask.maxAttempts,
      });
    }

  } finally {
    if (workspaceDir) {
      await destroyWorkspace(workspaceDir);
    }
  }
}

/** Returns the current queue stats for health/monitoring endpoints. */
export function getWorkerStats(): { queued: number; running: number; concurrency: number } {
  return {
    queued: queue.size,
    running: queue.pending,
    concurrency: config.worker.maxConcurrent,
  };
}
