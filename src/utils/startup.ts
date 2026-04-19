import { exec as execCb } from 'child_process';
import { promisify } from 'util';
import { config } from '../config/index';
import { logger } from './logger';

const exec = promisify(execCb);

export interface ClaudeCliInfo {
  available: boolean;
  version: string;
  path: string;
}

/**
 * Verifies that the Claude Code CLI binary is reachable and returns its version string.
 * Called during bootstrap so the operator is warned immediately on misconfiguration
 * rather than discovering the problem when the first task runs.
 *
 * A missing CLI is logged as a warning (not a fatal error) so the HTTP API remains
 * available for task management even when Claude is temporarily unavailable.
 */
export async function checkClaudeCli(): Promise<ClaudeCliInfo> {
  const cliPath = config.claude.cliPath;

  try {
    const { stdout } = await exec(`${cliPath} --version`, { timeout: 10_000 });
    const version = stdout.trim();
    logger.info('Claude Code CLI detected', { path: cliPath, version });
    return { available: true, version, path: cliPath };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      `Claude Code CLI not found at "${cliPath}". ` +
      `Tasks will fail until it is installed. ` +
      `Set CLAUDE_CLI_PATH to the correct path. Error: ${message}`,
    );
    return { available: false, version: '', path: cliPath };
  }
}

/**
 * Cached result of the startup check so the admin endpoint can return it
 * without re-running the check on every request.
 */
let cachedClaudeInfo: ClaudeCliInfo | null = null;

export async function getOrCheckClaudeCli(): Promise<ClaudeCliInfo> {
  if (!cachedClaudeInfo) {
    cachedClaudeInfo = await checkClaudeCli();
  }
  return cachedClaudeInfo;
}

/** Forces a fresh check (used by the admin endpoint). */
export async function recheckClaudeCli(): Promise<ClaudeCliInfo> {
  cachedClaudeInfo = await checkClaudeCli();
  return cachedClaudeInfo;
}
