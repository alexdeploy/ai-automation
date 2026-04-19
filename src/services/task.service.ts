import { Types } from 'mongoose';
import {
  createTask,
  listTasks,
  getTaskById,
  retryTask,
  updateTask,
} from '../repositories/task.repository';
import { ITask, TaskDocument, TaskStatus, ITaskLog } from '../models/task.model';
import { validateRepo } from '../utils/sanitize';
import { logger } from '../utils/logger';
import { getRepoConfig } from '../repositories/repoConfig.repository';

export interface CreateTaskInput {
  repo: string;
  title: string;
  description: string;
  priority?: number;
  maxAttempts?: number;
  scheduledAt?: Date;
}

/** Validates input and persists a new task. */
export async function createNewTask(input: CreateTaskInput): Promise<TaskDocument> {
  validateRepo(input.repo);

  // Fail early if there is no repo config — the worker would fail anyway, but catching
  // this at creation time gives a clear, actionable error before a slot is consumed.
  const repoConfig = await getRepoConfig(input.repo);
  if (!repoConfig) {
    throw Object.assign(
      new Error(
        `No configuration found for repo "${input.repo}". ` +
        `Register it first via POST /repos/config with lintCommand and testCommand.`,
      ),
      { status: 422 },
    );
  }

  const task = await createTask({
    repo: input.repo,
    title: input.title.trim(),
    description: input.description.trim(),
    priority: input.priority ?? 0,
    maxAttempts: input.maxAttempts ?? 3,
    scheduledAt: input.scheduledAt ?? new Date(),
    status: 'pending',
    attempts: 0,
    logs: [],
  });

  logger.info('Task created', { taskId: task._id.toString(), repo: input.repo });
  return task;
}

/** Returns all tasks, optionally filtered by status. */
export async function getTasks(statuses?: TaskStatus[]): Promise<TaskDocument[]> {
  return listTasks(statuses);
}

/** Returns a single task by id. Throws if not found. */
export async function getTask(id: string): Promise<TaskDocument> {
  if (!Types.ObjectId.isValid(id)) throw new Error(`Invalid task id: ${id}`);
  const task = await getTaskById(id);
  if (!task) throw new Error(`Task not found: ${id}`);
  return task;
}

/** Resets a failed task to pending. */
export async function retryFailedTask(id: string): Promise<TaskDocument> {
  const task = await retryTask(id);
  if (!task) throw new Error(`Task not found: ${id}`);
  logger.info('Task queued for retry', { taskId: id });
  return task;
}

/** Appends a structured log entry to the task's log array. */
export async function appendTaskLog(
  id: string,
  level: ITaskLog['level'],
  message: string,
  meta?: Record<string, unknown>,
): Promise<void> {
  const entry: ITaskLog = { timestamp: new Date(), level, message, ...(meta ? { meta } : {}) };
  await updateTask(id, { $push: { logs: entry } });
}

/** Marks a task as done and stores the execution result. */
export async function markTaskDone(
  id: string,
  result: ITask['result'],
): Promise<TaskDocument | null> {
  return updateTask(id, { $set: { status: 'done', result } });
}

/** Marks a task as failed and optionally appends an error log. */
export async function markTaskFailed(
  id: string,
  reason: string,
  meta?: Record<string, unknown>,
): Promise<TaskDocument | null> {
  await appendTaskLog(id, 'error', reason, meta);
  return updateTask(id, { $set: { status: 'failed' } });
}
