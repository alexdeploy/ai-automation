import { Types, UpdateQuery } from 'mongoose';
import { TaskModel, ITask, TaskDocument, TaskStatus } from '../models/task.model';

/**
 * Atomically claims the highest-priority pending task whose scheduledAt has passed.
 * Uses findOneAndUpdate so that concurrent workers never pick the same task.
 */
export async function claimNextTask(): Promise<TaskDocument | null> {
  const now = new Date();
  return TaskModel.findOneAndUpdate(
    {
      status: 'pending',
      scheduledAt: { $lte: now },
    },
    {
      $set: { status: 'in_progress' },
      $inc: { attempts: 1 },
    },
    {
      sort: { priority: -1, createdAt: 1 },
      new: true,
      includeResultMetadata: false,
    },
  ).exec();
}

/** Returns all tasks matching the given statuses, newest first. */
export async function listTasks(statuses?: TaskStatus[]): Promise<TaskDocument[]> {
  const filter = statuses?.length ? { status: { $in: statuses } } : {};
  return TaskModel.find(filter).sort({ createdAt: -1 }).exec();
}

/** Returns a single task by its MongoDB ObjectId. */
export async function getTaskById(id: string): Promise<TaskDocument | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  return TaskModel.findById(id).exec();
}

/** Persists a new task document and returns it. */
export async function createTask(data: Partial<ITask>): Promise<TaskDocument> {
  return TaskModel.create(data);
}

/** Applies a partial update to an existing task. */
export async function updateTask(
  id: string,
  update: UpdateQuery<ITask>,
): Promise<TaskDocument | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  return TaskModel.findByIdAndUpdate(id, update, { new: true }).exec();
}

/**
 * Resets a failed task back to pending so the worker picks it up again on the
 * next scheduler tick.  Respects the maxAttempts ceiling.
 */
export async function retryTask(id: string): Promise<TaskDocument | null> {
  if (!Types.ObjectId.isValid(id)) return null;

  const task = await TaskModel.findById(id).exec();
  if (!task) return null;

  if (task.attempts >= task.maxAttempts) {
    throw new Error(
      `Task ${id} has reached maxAttempts (${task.maxAttempts}). Cannot retry.`,
    );
  }

  task.status = 'pending';
  task.scheduledAt = new Date();
  await task.save();
  return task;
}

/**
 * Atomically pushes multiple log entries into a task's log array in one write.
 * Used by the live-streaming worker to batch-flush Claude output lines.
 */
export async function appendManyLogs(
  id: string,
  entries: Array<{ timestamp: Date; level: 'info' | 'warn' | 'error'; message: string }>,
): Promise<void> {
  if (!Types.ObjectId.isValid(id) || entries.length === 0) return;
  await TaskModel.findByIdAndUpdate(id, { $push: { logs: { $each: entries } } }).exec();
}

/**
 * Finds tasks that have been stuck in "in_progress" for more than the given
 * threshold (milliseconds) — used by a recovery sweep to avoid zombie tasks.
 */
export async function findStuckTasks(thresholdMs: number): Promise<TaskDocument[]> {
  const cutoff = new Date(Date.now() - thresholdMs);
  return TaskModel.find({
    status: 'in_progress',
    updatedAt: { $lt: cutoff },
  }).exec();
}
