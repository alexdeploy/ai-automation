import { Request, Response, NextFunction } from 'express';
import {
  createNewTask,
  getTasks,
  getTask,
  retryFailedTask,
  CreateTaskInput,
} from '../../services/task.service';
import { triggerNextTask } from '../../services/worker.service';
import { logger } from '../../utils/logger';

/** POST /tasks — Create a new task */
export async function createTaskHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { repo, title, description, priority, maxAttempts, scheduledAt } = req.body as Partial<CreateTaskInput & { scheduledAt: string }>;

    if (!repo || !title || !description) {
      res.status(400).json({ error: 'repo, title, and description are required' });
      return;
    }

    const task = await createNewTask({
      repo,
      title,
      description,
      priority: priority !== undefined ? Number(priority) : 0,
      maxAttempts: maxAttempts !== undefined ? Number(maxAttempts) : 3,
      scheduledAt: scheduledAt ? new Date(scheduledAt) : undefined,
    });

    res.status(201).json(task);
  } catch (err) {
    next(err);
  }
}

/** GET /tasks — List tasks, optionally filter by ?status=pending,done,... */
export async function listTasksHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const statusParam = req.query['status'] as string | undefined;
    const statuses = statusParam
      ? (statusParam.split(',').map((s) => s.trim()) as Parameters<typeof getTasks>[0])
      : undefined;

    const tasks = await getTasks(statuses);
    res.json(tasks);
  } catch (err) {
    next(err);
  }
}

/** POST /tasks/:id/run — Manually trigger a specific task (must be pending) */
export async function runTaskHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params;
    const task = await getTask(id);

    if (task.status !== 'pending') {
      res.status(409).json({
        error: `Task is not pending (current status: ${task.status}). Only pending tasks can be run.`,
      });
      return;
    }

    // Trigger the worker asynchronously — the task will be picked on the next claim
    triggerNextTask().catch((err) => {
      logger.error('Error triggering task manually', { taskId: id, err });
    });

    res.json({ message: 'Task has been queued for execution', taskId: id });
  } catch (err) {
    next(err);
  }
}

/** POST /tasks/:id/retry — Reset a failed task to pending */
export async function retryTaskHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params;
    const task = await retryFailedTask(id);
    res.json(task);
  } catch (err) {
    next(err);
  }
}

/** GET /tasks/:id — Get a single task */
export async function getTaskHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params;
    const task = await getTask(id);
    res.json(task);
  } catch (err) {
    next(err);
  }
}
