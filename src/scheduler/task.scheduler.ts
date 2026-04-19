import cron from 'node-cron';
import { logger } from '../utils/logger';
import { triggerNextTask } from '../services/worker.service';
import { findStuckTasks, updateTask } from '../repositories/task.repository';

/** Threshold after which an in_progress task is considered stuck (20 minutes) */
const STUCK_THRESHOLD_MS = 20 * 60 * 1000;

/** Active cron task handle — stored so we can stop the scheduler gracefully. */
let schedulerHandle: cron.ScheduledTask | null = null;

/**
 * Starts the scheduler.
 *
 * Every minute it:
 *   1. Rescues tasks that are stuck in "in_progress" beyond the timeout threshold.
 *   2. Triggers the worker to claim and run the next eligible pending task.
 */
export function startScheduler(): void {
  if (schedulerHandle) {
    logger.warn('Scheduler already running');
    return;
  }

  // Convert milliseconds to a cron expression (capped at every minute minimum).
  // For production we always poll every minute; the interval config is kept for
  // future fine-tuning without changing the cron library.
  const cronExpression = '* * * * *'; // every minute

  schedulerHandle = cron.schedule(cronExpression, async () => {
    logger.debug('Scheduler tick');

    try {
      await rescueStuckTasks();
    } catch (err) {
      logger.error('Error during stuck-task rescue', { err });
    }

    try {
      await triggerNextTask();
    } catch (err) {
      logger.error('Error during task trigger', { err });
    }
  });

  logger.info('Scheduler started', { cronExpression });
}

/** Stops the scheduler and releases the cron handle. */
export function stopScheduler(): void {
  schedulerHandle?.stop();
  schedulerHandle = null;
  logger.info('Scheduler stopped');
}

export interface RescueResult {
  rescheduled: number;
  failed: number;
  ids: string[];
}

/**
 * Finds tasks stuck in "in_progress" beyond STUCK_THRESHOLD_MS and resets them.
 * Exported so the admin endpoint can call it on demand in addition to the automatic
 * cron sweep.
 */
export async function runRescue(): Promise<RescueResult> {
  const stuck = await findStuckTasks(STUCK_THRESHOLD_MS);
  const result: RescueResult = { rescheduled: 0, failed: 0, ids: [] };

  if (stuck.length === 0) return result;

  logger.warn(`Found ${stuck.length} stuck task(s) — running rescue`, {
    ids: stuck.map((t) => t._id.toString()),
  });

  for (const task of stuck) {
    const taskId = task._id.toString();
    result.ids.push(taskId);

    if (task.attempts < task.maxAttempts) {
      await updateTask(taskId, {
        $set: { status: 'pending', scheduledAt: new Date() },
        $push: {
          logs: {
            timestamp: new Date(),
            level: 'warn',
            message: 'Task was stuck in in_progress and has been rescheduled by the rescue sweep.',
          },
        },
      });
      result.rescheduled++;
      logger.info('Stuck task rescheduled', { taskId });
    } else {
      await updateTask(taskId, {
        $set: { status: 'failed' },
        $push: {
          logs: {
            timestamp: new Date(),
            level: 'error',
            message: 'Task reached maxAttempts while stuck in in_progress. Marked as failed.',
          },
        },
      });
      result.failed++;
      logger.warn('Stuck task exhausted retries, marked failed', { taskId });
    }
  }

  return result;
}

/** Private alias used by the cron tick. */
async function rescueStuckTasks(): Promise<void> {
  await runRescue();
}
