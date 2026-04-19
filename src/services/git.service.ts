import { exec as execCb } from 'child_process';
import { promisify } from 'util';
import { config } from '../config/index';
import { logger } from '../utils/logger';
import { sanitizeShellArg } from '../utils/sanitize';

const exec = promisify(execCb);

/** Timeout for individual git commands (30 seconds) */
const GIT_TIMEOUT_MS = 30_000;

/** Runs a git command inside the given directory and returns stdout. */
async function git(cwd: string, args: string): Promise<string> {
  const { stdout, stderr } = await exec(`git ${args}`, { cwd, timeout: GIT_TIMEOUT_MS });
  if (stderr && !stderr.startsWith('hint:') && !stderr.includes('warning:')) {
    logger.debug('git stderr', { cwd, args, stderr });
  }
  return stdout.trim();
}

/**
 * Clones a GitHub repo into a target directory using token-based HTTPS auth.
 * The token is embedded in the remote URL and never appears in logs.
 */
export async function cloneRepo(repo: string, targetDir: string): Promise<void> {
  const safeRepo = sanitizeShellArg(repo);
  const token = config.github.token;
  const remoteUrl = `https://x-access-token:${token}@github.com/${safeRepo}.git`;

  logger.info('Cloning repository', { repo: safeRepo, targetDir });

  await exec(
    `git clone --depth=50 "${remoteUrl}" "${targetDir}"`,
    { timeout: 120_000 },
  );

  // Store credentials for subsequent push (token already embedded; configure user identity)
  await git(targetDir, 'config user.email "ai-automation-bot@noreply.github.com"');
  await git(targetDir, 'config user.name "AI Automation Bot"');
}

/**
 * Returns the name of the currently checked-out branch.
 */
export async function getCurrentBranch(repoDir: string): Promise<string> {
  return git(repoDir, 'rev-parse --abbrev-ref HEAD');
}

/**
 * Returns the SHA of the latest commit on the current branch.
 * Returns an empty string if no commits exist.
 */
export async function getLatestCommitSha(repoDir: string): Promise<string> {
  try {
    return await git(repoDir, 'rev-parse HEAD');
  } catch {
    return '';
  }
}

/**
 * Returns true when the working tree has no uncommitted changes.
 */
export async function isWorkingTreeClean(repoDir: string): Promise<boolean> {
  const status = await git(repoDir, 'status --porcelain');
  return status.length === 0;
}

/**
 * Returns the number of commits that exist on the current branch relative to
 * the remote base branch (i.e. how many commits Claude added).
 */
export async function countNewCommits(repoDir: string, baseBranch: string): Promise<number> {
  try {
    const output = await git(
      repoDir,
      `rev-list --count HEAD ^origin/${sanitizeShellArg(baseBranch)}`,
    );
    return parseInt(output, 10) || 0;
  } catch {
    // If comparison fails (e.g. initial commit), fall back to total count
    const output = await git(repoDir, 'rev-list --count HEAD');
    return parseInt(output, 10) || 0;
  }
}

/**
 * Pushes the current branch to the origin remote.
 * Uses --set-upstream so the remote tracking branch is established.
 */
export async function pushBranch(repoDir: string, branchName: string): Promise<void> {
  const safe = sanitizeShellArg(branchName);
  logger.info('Pushing branch', { branchName: safe });
  await git(repoDir, `push --set-upstream origin ${safe}`);
}

/**
 * Creates a new branch and switches to it. Throws if the name is "main" or "master"
 * so the worker can never accidentally place Claude on a protected branch.
 */
export async function createBranch(repoDir: string, branchName: string): Promise<void> {
  const safe = sanitizeShellArg(branchName);
  if (safe === 'main' || safe === 'master') {
    throw new Error(`createBranch: refusing to create protected branch "${safe}"`);
  }
  await git(repoDir, `checkout -b ${safe}`);
  logger.info('Branch created and checked out', { branchName: safe });
}

/**
 * Fetches the latest remote state (needed to compute commit deltas against origin).
 */
export async function fetchOrigin(repoDir: string): Promise<void> {
  await exec(`git -C "${repoDir}" fetch origin --quiet`, { timeout: 60_000 });
}
