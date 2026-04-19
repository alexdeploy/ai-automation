import { Request, Response, NextFunction } from 'express';
import {
  getRepoConfig,
  listRepoConfigs,
  upsertRepoConfig,
} from '../../repositories/repoConfig.repository';
import { validateRepo } from '../../utils/sanitize';

/** GET /repos — List all repository configurations */
export async function listReposHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const configs = await listRepoConfigs();
    res.json(configs);
  } catch (err) {
    next(err);
  }
}

/** GET /repos/:owner/:repo — Get a single repo config */
export async function getRepoHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const repo = `${req.params['owner']}/${req.params['repo']}`;
    validateRepo(repo);

    const repoConfig = await getRepoConfig(repo);
    if (!repoConfig) {
      res.status(404).json({ error: `No configuration found for repo "${repo}"` });
      return;
    }

    res.json(repoConfig);
  } catch (err) {
    next(err);
  }
}

/** POST /repos/config — Create or update a repository configuration */
export async function upsertRepoConfigHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { repo, baseBranch, testCommand, lintCommand, claudeConfigPath } = req.body as {
      repo?: string;
      baseBranch?: string;
      testCommand?: string;
      lintCommand?: string;
      claudeConfigPath?: string;
    };

    if (!repo || !testCommand || !lintCommand) {
      res.status(400).json({ error: 'repo, testCommand, and lintCommand are required' });
      return;
    }

    validateRepo(repo);

    const saved = await upsertRepoConfig({
      repo,
      baseBranch: baseBranch ?? 'main',
      testCommand,
      lintCommand,
      claudeConfigPath: claudeConfigPath ?? '.claude',
    });

    res.status(201).json(saved);
  } catch (err) {
    next(err);
  }
}
