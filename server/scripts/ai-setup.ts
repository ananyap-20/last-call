import type { CallOptions } from '../src/ai/provider.ts';
import { type Config, loadConfig, loadEnvFile } from '../src/config.ts';
import { SEED_ENTRANCES } from '../src/seed.ts';

/** The same entrances that every new room gets, with fixed ids for the test. */
export const ENTRANCES = SEED_ENTRANCES.map((entrance, i) => ({
  id: i === 0 ? 'ap_east' : 'ap_west',
  ...entrance,
}));

export const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

export function setup(): { config: Config; options: CallOptions } {
  loadEnvFile();
  const config = loadConfig();
  return {
    config,
    options: {
      timeoutMs: config.aiTimeoutMs,
      signal: new AbortController().signal,
      spend: () => {}, // outside any room, so there is no room limit to count
    },
  };
}

export const missing = (job: 'SPEECH' | 'LLM'): string =>
  `NOT TESTED: set ${job}_BASE_URL, ${job}_API_KEY and ${job}_MODEL in .env first.`;
