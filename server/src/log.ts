// Logs must never contain keys, tokens, message text or transcripts.

export function logInfo(message: string): void {
  process.stdout.write(`${new Date().toISOString()} ${message}\n`);
}

export function logError(message: string, error?: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.name) : '';
  process.stderr.write(`${new Date().toISOString()} ERROR ${message} ${detail}\n`);
}
