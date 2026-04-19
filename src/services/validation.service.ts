import { exec as execCb } from 'child_process';
import { promisify } from 'util';
import { logger } from '../utils/logger';
import { truncate } from '../utils/sanitize';

const exec = promisify(execCb);

/** Result of a single validation step */
export interface ValidationResult {
  step: 'install' | 'lint' | 'test';
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

/** Timeout for each validation command (10 minutes) */
const VALIDATION_TIMEOUT_MS = 600_000;

async function runCommand(
  cwd: string,
  command: string,
  step: ValidationResult['step'],
): Promise<ValidationResult> {
  const start = Date.now();
  logger.info(`Running validation step: ${step}`, { cwd, command });

  try {
    const { stdout, stderr } = await exec(command, {
      cwd,
      timeout: VALIDATION_TIMEOUT_MS,
      env: {
        ...process.env,
        CI: 'true',
        // Force development mode so npm/pnpm/yarn always install devDependencies.
        // Without this, NODE_ENV=production (inherited from the server process)
        // causes npm to skip devDependencies, breaking lint and test commands.
        NODE_ENV: 'development',
      },
    });

    const durationMs = Date.now() - start;
    logger.info(`Validation step passed: ${step}`, { durationMs });

    return {
      step,
      success: true,
      stdout: truncate(stdout),
      stderr: truncate(stderr),
      exitCode: 0,
      durationMs,
    };
  } catch (err: unknown) {
    const durationMs = Date.now() - start;
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };

    logger.warn(`Validation step failed: ${step}`, { durationMs, exitCode: e.code });

    return {
      step,
      success: false,
      stdout: truncate(e.stdout ?? ''),
      stderr: truncate(e.stderr ?? e.message ?? ''),
      exitCode: e.code ?? 1,
      durationMs,
    };
  }
}

/**
 * Installs project dependencies inside the workspace.
 * Detects the package manager from lockfiles (pnpm > yarn > npm).
 */
export async function installDependencies(repoDir: string): Promise<ValidationResult> {
  const { existsSync } = await import('fs');

  // npm ci is the correct "frozen lockfile" command for npm — it reads
  // package-lock.json exactly and errors if it's out of date.
  // --frozen-lockfile is yarn/pnpm syntax; npm silently ignores it.
  let installCommand = 'npm ci';
  if (existsSync(`${repoDir}/pnpm-lock.yaml`)) {
    installCommand = 'pnpm install --frozen-lockfile';
  } else if (existsSync(`${repoDir}/yarn.lock`)) {
    installCommand = 'yarn install --frozen-lockfile';
  }

  return runCommand(repoDir, installCommand, 'install');
}

/**
 * Runs the repository's lint command.
 */
export async function runLint(repoDir: string, lintCommand: string): Promise<ValidationResult> {
  return runCommand(repoDir, lintCommand, 'lint');
}

/**
 * Runs the repository's test command.
 */
export async function runTests(repoDir: string, testCommand: string): Promise<ValidationResult> {
  return runCommand(repoDir, testCommand, 'test');
}

/**
 * Runs all validation steps in sequence.
 * Aborts on the first failure to save time.
 * Returns an array of all executed step results.
 */
export async function runFullValidation(
  repoDir: string,
  lintCommand: string,
  testCommand: string,
): Promise<ValidationResult[]> {
  const results: ValidationResult[] = [];

  const install = await installDependencies(repoDir);
  results.push(install);
  if (!install.success) return results;

  const lint = await runLint(repoDir, lintCommand);
  results.push(lint);
  if (!lint.success) return results;

  const test = await runTests(repoDir, testCommand);
  results.push(test);

  return results;
}
