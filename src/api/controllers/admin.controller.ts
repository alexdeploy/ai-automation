import { Request, Response, NextFunction } from 'express';
import { recheckClaudeCli, getOrCheckClaudeCli } from '../../utils/startup';
import { runRescue } from '../../scheduler/task.scheduler';
import { getWorkerStats } from '../../services/worker.service';
import { getTaskById } from '../../repositories/task.repository';
import { Types } from 'mongoose';

/** How often the SSE stream polls MongoDB for new log entries (milliseconds) */
const SSE_POLL_INTERVAL_MS = 1_000;

/**
 * GET /admin/health
 * Returns a detailed system health snapshot: DB state, Claude CLI, worker queue.
 */
export async function systemHealthHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const claude = await getOrCheckClaudeCli();
    const worker = getWorkerStats();

    res.json({
      claude,
      worker,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /admin/claude/check
 * Forces a fresh check of the Claude Code CLI binary and returns the result.
 * Useful to verify that CLAUDE_CLI_PATH is correct after a config change.
 */
export async function checkClaudeHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await recheckClaudeCli();
    res.status(result.available ? 200 : 503).json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /admin/rescue
 * Manually triggers the stuck-task rescue sweep.
 * Normally this runs automatically every minute, but this endpoint lets you
 * run it immediately after a worker crash without waiting for the next tick.
 */
export async function rescueHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rescued = await runRescue();
    res.json({
      message: `Rescue sweep completed. ${rescued.rescheduled} rescheduled, ${rescued.failed} marked failed.`,
      ...rescued,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /admin/tasks/:id/logs
 * Returns the full structured log array for a task with filtering support.
 *
 * Query params:
 *   ?level=error          — filter by log level (info | warn | error)
 *   ?step=test            — filter by message substring (e.g. "test", "lint", "Claude")
 */
export async function taskLogsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ error: `Invalid task id: ${id}` });
      return;
    }

    const task = await getTaskById(id);
    if (!task) {
      res.status(404).json({ error: `Task not found: ${id}` });
      return;
    }

    const { level, step } = req.query as { level?: string; step?: string };

    let logs = task.logs;
    if (level) {
      logs = logs.filter((l) => l.level === level);
    }
    if (step) {
      const lower = step.toLowerCase();
      logs = logs.filter((l) => l.message.toLowerCase().includes(lower));
    }

    res.json({
      taskId: id,
      status: task.status,
      totalLogs: task.logs.length,
      filteredLogs: logs.length,
      logs,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /admin/tasks/:id/stream
 * Server-Sent Events stream of live task logs.
 *
 * Polls MongoDB every second and pushes new log entries as SSE events.
 * Closes automatically when the task reaches a terminal state (done | failed).
 *
 * Query params:
 *   ?from=N   Start streaming from log index N (default: 0).
 *             Pass the last received index + 1 to resume after a disconnect.
 *
 * Event types:
 *   log   — a single ITaskLog entry with an extra `index` field
 *   end   — task finished; payload: { status, result }
 *   error — task not found or internal error
 *
 * Usage:
 *   const es = new EventSource('/admin/tasks/<id>/stream');
 *   es.addEventListener('log',  e => console.log(JSON.parse(e.data)));
 *   es.addEventListener('end',  e => { console.log(JSON.parse(e.data)); es.close(); });
 *   es.addEventListener('error', e => es.close());
 */
export async function streamTaskLogsHandler(
  req: Request,
  res: Response,
  _next: NextFunction,
): Promise<void> {
  const { id } = req.params;

  if (!Types.ObjectId.isValid(id)) {
    res.status(400).json({ error: `Invalid task id: ${id}` });
    return;
  }

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable Nginx buffering
  res.flushHeaders();

  let cursor = Math.max(0, parseInt((req.query['from'] as string) ?? '0', 10));
  let closed = false;

  req.on('close', () => { closed = true; });

  // Initial keepalive comment so the client knows the connection is open
  res.write(': connected\n\n');

  const poll = async (): Promise<void> => {
    if (closed) return;

    try {
      const task = await getTaskById(id);

      if (!task) {
        res.write(`event: error\ndata: ${JSON.stringify({ message: `Task ${id} not found` })}\n\n`);
        res.end();
        return;
      }

      // Push any log entries added since the last poll
      const newLogs = task.logs.slice(cursor);
      for (const entry of newLogs) {
        res.write(`event: log\ndata: ${JSON.stringify({ index: cursor, ...entry })}\n\n`);
        cursor++;
      }

      // Close stream when task is terminal
      if (task.status === 'done' || task.status === 'failed') {
        res.write(
          `event: end\ndata: ${JSON.stringify({ status: task.status, result: task.result ?? null })}\n\n`,
        );
        res.end();
        return;
      }

      // Schedule next poll
      setTimeout(() => { poll().catch(() => { res.end(); }); }, SSE_POLL_INTERVAL_MS);

    } catch (err: unknown) {
      if (!closed) {
        const message = err instanceof Error ? err.message : String(err);
        res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
        res.end();
      }
    }
  };

  poll().catch(() => { res.end(); });
}
