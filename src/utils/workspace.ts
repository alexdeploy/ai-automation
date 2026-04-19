import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config/index';
import { logger } from './logger';

/**
 * Creates a unique isolated directory under the configured base workspace dir.
 * Returns the absolute path to the new directory.
 */
export async function createWorkspace(taskId: string): Promise<string> {
  const workspaceDir = path.join(config.workspace.baseDir, `task-${taskId}-${uuidv4()}`);
  await fs.mkdir(workspaceDir, { recursive: true });
  logger.debug('Workspace created', { workspaceDir, taskId });
  return workspaceDir;
}

/**
 * Recursively removes a workspace directory.
 * Silently ignores errors so a cleanup failure never kills the worker process.
 */
export async function destroyWorkspace(workspaceDir: string): Promise<void> {
  try {
    await fs.rm(workspaceDir, { recursive: true, force: true });
    logger.debug('Workspace destroyed', { workspaceDir });
  } catch (err) {
    logger.warn('Failed to destroy workspace', { workspaceDir, err });
  }
}
