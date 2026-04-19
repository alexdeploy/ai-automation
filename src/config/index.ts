import dotenv from 'dotenv';
dotenv.config();

function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

function optionalInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) throw new Error(`Environment variable ${key} must be an integer, got: ${raw}`);
  return parsed;
}

export const config = {
  server: {
    port: optionalInt('PORT', 3000),
    nodeEnv: optional('NODE_ENV', 'development'),
  },
  mongodb: {
    uri: optional('MONGODB_URI', 'mongodb://localhost:27017/ai-automation'),
  },
  github: {
    /** Personal Access Token with repo + pull_requests scopes */
    token: required('GITHUB_TOKEN'),
  },
  claude: {
    /** Absolute path or name of the `claude` binary */
    cliPath: optional('CLAUDE_CLI_PATH', 'claude'),
    /** Hard timeout per Claude invocation in milliseconds */
    timeoutMs: optionalInt('CLAUDE_TIMEOUT_MS', 600_000),
  },
  scheduler: {
    /** Polling interval in milliseconds */
    intervalMs: optionalInt('SCHEDULER_INTERVAL_MS', 60_000),
  },
  worker: {
    /** Maximum tasks running in parallel */
    maxConcurrent: optionalInt('WORKER_MAX_CONCURRENT', 1),
  },
  workspace: {
    /** Parent directory for ephemeral task workspaces */
    baseDir: optional('WORKSPACE_BASE_DIR', '/tmp/ai-automation-workspaces'),
  },
} as const;

export type Config = typeof config;
