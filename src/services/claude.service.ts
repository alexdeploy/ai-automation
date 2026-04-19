import { spawn } from 'child_process';
import { config } from '../config/index';
import { logger } from '../utils/logger';
import { truncate } from '../utils/sanitize';

export interface ClaudeExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ClaudeTaskContext {
  taskId: string;
  /** Branch that was already checked out by the worker before Claude runs */
  branchName: string;
  title: string;
  description: string;
  repo: string;
  claudeConfigPath: string;
}

/**
 * Builds a structured, token-efficient prompt for Claude Code.
 *
 * The prompt is deliberately constrained:
 *  - Claude is told exactly what to do and what NOT to do
 *  - No full-repo analysis is requested
 *  - A single branch + commit flow is prescribed to keep diffs minimal
 *  - Claude is instructed not to push (the worker validates and pushes after)
 */
export function buildClaudePrompt(ctx: ClaudeTaskContext): string {
  return `You are an AI developer working inside the repository. Follow these instructions exactly.

## Current state
- You are already on branch \`${ctx.branchName}\`. Do NOT create or switch branches.
- Do NOT run \`git checkout\`, \`git branch\`, or \`git push\`.

## Task
**Title:** ${ctx.title}

**Description:**
${ctx.description}

## Implementation constraints
- Make ONLY the minimal changes required to fulfil the task.
- Do NOT refactor code unrelated to the task.
- Do NOT add new dependencies unless the task explicitly requires them.
- Follow the existing code style and conventions of this repository.
- Do NOT break existing tests.

## After implementing
Stage and commit with a descriptive message:
\`\`\`
git add -A
git commit -m "<type>: <short summary>"
\`\`\`

Do NOT push. Do NOT open a pull request. Stop after the commit.

## Repository conventions
- Config path: \`${ctx.claudeConfigPath}\`
- Check CLAUDE.md or .claude/ for project-specific rules before editing.

## Completion signal
Last line of your output must be exactly \`TASK_COMPLETE\` on success,
or \`TASK_FAILED: <reason>\` if you cannot complete the task.
`.trim();
}

/**
 * Invokes the Claude Code CLI non-interactively inside the given workspace directory.
 *
 * Claude Code is called with `--print` (non-interactive mode) so it processes
 * the prompt and exits. stdout/stderr are streamed for logging and returned.
 */
/**
 * Called for every non-empty line Claude writes to stdout.
 * Used by the worker to stream live output into the task's log array.
 */
export type OnClaudeLine = (line: string) => void;

export async function executeClaudeCode(
  workspaceDir: string,
  ctx: ClaudeTaskContext,
  onLine?: OnClaudeLine,
): Promise<ClaudeExecutionResult> {
  const prompt = buildClaudePrompt(ctx);
  const cliPath = config.claude.cliPath;
  const timeoutMs = config.claude.timeoutMs;

  logger.info('Executing Claude Code', { taskId: ctx.taskId, workspaceDir });

  return new Promise((resolve, reject) => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    // Partial line buffer: chunks may not end on a newline boundary
    let lineBuffer = '';

    // --dangerously-skip-permissions: required for non-interactive automation.
    // The worker already isolates each task in a disposable workspace, so
    // there is no persistent state that Claude could accidentally damage.
    const child = spawn(cliPath, ['--print', '--dangerously-skip-permissions', prompt], {
      cwd: workspaceDir,
      env: {
        ...process.env,
        // Ensure Claude Code does not try to open a browser / TTY
        TERM: 'dumb',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stdoutChunks.push(text);

      // Process complete lines and fire onLine for each one
      if (onLine) {
        lineBuffer += text;
        const lines = lineBuffer.split('\n');
        // The last element is an incomplete line — keep it buffered
        lineBuffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed) onLine(trimmed);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderrChunks.push(text);
      // Surface stderr at warn level so it's always visible in logs
      logger.warn('[claude stderr]', { taskId: ctx.taskId, text: text.trim().slice(0, 500) });
    });

    const timer = setTimeout(() => {
      logger.warn('Claude execution timed out — killing process', { taskId: ctx.taskId });
      child.kill('SIGTERM');
      reject(new Error(`Claude Code timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      const result: ClaudeExecutionResult = {
        stdout: truncate(stdoutChunks.join('')),
        stderr: truncate(stderrChunks.join('')),
        exitCode: code ?? 1,
      };
      resolve(result);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to spawn Claude Code: ${err.message}`));
    });
  });
}

/**
 * Parses Claude's stdout to determine whether the task completed successfully.
 * Looks for the `TASK_COMPLETE` sentinel or a `TASK_FAILED:` prefix.
 */
export function parseClaudeOutcome(stdout: string): { success: boolean; reason?: string } {
  const lines = stdout.split('\n').map((l) => l.trim());

  for (const line of lines.reverse()) {
    if (line === 'TASK_COMPLETE') return { success: true };
    if (line.startsWith('TASK_FAILED:')) {
      return { success: false, reason: line.replace('TASK_FAILED:', '').trim() };
    }
  }

  // If Claude exited 0 but didn't emit a sentinel, treat as success and let
  // the git validation step confirm that actual changes were made.
  return { success: true };
}
