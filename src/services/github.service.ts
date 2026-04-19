import axios from 'axios';
import { config } from '../config/index';
import { logger } from '../utils/logger';
import { sanitizeShellArg } from '../utils/sanitize';

const GITHUB_API = 'https://api.github.com';

function githubHeaders() {
  return {
    Authorization: `Bearer ${config.github.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

export interface PullRequestInput {
  repo: string;
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
}

export interface PullRequestResult {
  number: number;
  url: string;
  nodeId: string;
}

/**
 * Looks up an open pull request for the given head branch.
 * Returns null when no open PR exists.
 */
export async function findExistingPR(
  repo: string,
  headBranch: string,
  baseBranch: string,
): Promise<PullRequestResult | null> {
  const [owner, repoName] = sanitizeShellArg(repo).split('/');
  const url = `${GITHUB_API}/repos/${owner}/${repoName}/pulls`;

  const response = await axios.get<Array<{ number: number; html_url: string; node_id: string }>>(
    url,
    {
      params: { head: `${owner}:${headBranch}`, base: baseBranch, state: 'open', per_page: 1 },
      headers: githubHeaders(),
    },
  );

  const existing = response.data[0];
  if (!existing) return null;

  logger.info('Found existing open PR', { repo, prNumber: existing.number, headBranch });
  return { number: existing.number, url: existing.html_url, nodeId: existing.node_id };
}

/**
 * Creates a pull request via the GitHub REST API.
 * Idempotent: if a PR for this branch is already open, it returns the existing one
 * instead of failing with a 422. This is the ONLY GitHub API call the system makes
 * — all git operations use the CLI.
 */
export async function createPullRequest(input: PullRequestInput): Promise<PullRequestResult> {
  const { repo, title, body, headBranch, baseBranch } = input;

  if (headBranch === 'main' || headBranch === 'master') {
    throw new Error(`Refusing to create PR from protected branch: ${headBranch}`);
  }

  const [owner, repoName] = sanitizeShellArg(repo).split('/');
  const url = `${GITHUB_API}/repos/${owner}/${repoName}/pulls`;

  logger.info('Creating pull request', { repo, headBranch, baseBranch });

  try {
    const response = await axios.post<{ number: number; html_url: string; node_id: string }>(
      url,
      { title, body, head: headBranch, base: baseBranch, draft: false },
      { headers: githubHeaders() },
    );

    const pr = response.data;
    logger.info('Pull request created', { repo, prNumber: pr.number, prUrl: pr.html_url });
    return { number: pr.number, url: pr.html_url, nodeId: pr.node_id };

  } catch (err: unknown) {
    // GitHub returns 422 when a PR for this branch already exists.
    // Recover gracefully by returning the existing PR instead of failing the task.
    if (axios.isAxiosError(err) && err.response?.status === 422) {
      const existing = await findExistingPR(repo, headBranch, baseBranch);
      if (existing) {
        logger.warn('PR already exists — returning existing PR', {
          repo,
          headBranch,
          prNumber: existing.number,
        });
        return existing;
      }
      // 422 for a different reason (e.g. base branch not found) — surface the real error
      const detail = (err.response.data as { message?: string }).message ?? '422 Unprocessable Entity';
      throw new Error(`GitHub API 422: ${detail}`);
    }
    throw err;
  }
}

/**
 * Builds the PR description body from a task and its validation summary.
 */
export function buildPrBody(
  _taskTitle: string,
  taskDescription: string,
  taskId: string,
  validationSummary: string,
): string {
  return `## Summary

${taskDescription}

## Changes

_Automated implementation by [AI Automation](https://github.com/ai-automation). Task ID: \`${taskId}\`_

## Validation

\`\`\`
${validationSummary}
\`\`\`

---
*This PR was opened automatically. Please review carefully before merging.*
`.trim();
}
