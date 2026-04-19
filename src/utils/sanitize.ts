/**
 * Strips characters that could be used for shell injection from untrusted strings.
 * Applied to all user-supplied values before they reach exec / spawn calls.
 */
export function sanitizeShellArg(value: string): string {
  // Allow alphanumeric, dash, underscore, dot, forward slash, at-sign (for owner/repo)
  return value.replace(/[^a-zA-Z0-9\-_./@]/g, '');
}

/**
 * Validates that a repo string matches the "owner/repo" format
 * and contains no path traversal or injection sequences.
 */
export function validateRepo(repo: string): void {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw new Error(`Invalid repo format: "${repo}". Expected "owner/repo".`);
  }
}

/**
 * Validates a branch name: no shell-special characters, not "main" or "master".
 */
export function validateBranchName(branch: string): void {
  if (!/^[a-zA-Z0-9_/.-]+$/.test(branch)) {
    throw new Error(`Invalid branch name: "${branch}"`);
  }
  if (branch === 'main' || branch === 'master') {
    throw new Error(`Branch name cannot be "main" or "master"`);
  }
}

/**
 * Truncates a string to a safe maximum length to avoid excessively large log entries.
 */
export function truncate(value: string, maxLen = 10_000): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen) + `\n… [truncated ${value.length - maxLen} chars]`;
}
