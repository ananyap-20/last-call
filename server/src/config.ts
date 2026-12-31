import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const MIN_FREE_DISK_BYTES = 200 * 1024 * 1024;

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..');

/** Loads .env if there is one. Variables that are already set win. */
export function loadEnvFile(): void {
  const file = path.join(ROOT_DIR, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

const emptyToUndefined = (value: unknown): unknown => (value === '' ? undefined : value);
const optionalText = z.preprocess(emptyToUndefined, z.string().trim().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const integer = (fallback: number, min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

const envSchema = z.object({
  PORT: integer(3000, 0, 65535),
  DATA_DIR: z.preprocess(emptyToUndefined, z.string().default('./data')),
  ALLOWED_ORIGINS: z.preprocess(emptyToUndefined, z.string().default('')),
  SPEECH_BASE_URL: optionalUrl,
  SPEECH_API_KEY: optionalText,
  SPEECH_MODEL: optionalText,
  LLM_BASE_URL: optionalUrl,
  LLM_API_KEY: optionalText,
  LLM_MODEL: optionalText,
  AI_CALLS_PER_ROOM: integer(40, 0, 10_000),
  // All rooms together, to protect the bill.
  AI_CALLS_PER_HOUR: integer(600, 0, 1_000_000),
  AI_CONCURRENCY: integer(2, 1, 20),
  SPEECH_MIN_INTERVAL_MS: integer(1000, 0, 60_000),
  // Number of proxies in front of the server. Needed so IP limits see the real visitor.
  TRUST_PROXY: integer(0, 0, 5),
  // Judges often share one Wi-Fi address, so this is generous.
  ROOMS_PER_HOUR_PER_IP: integer(60, 1, 100_000),
});

export interface Provider {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  port: number;
  dataDir: string;
  allowedOrigins: readonly string[];
  speech: Provider | null;
  llm: Provider | null;
  aiCallsPerRoom: number;
  aiCallsPerHour: number;
  aiConcurrency: number;
  speechMinIntervalMs: number;
  aiTimeoutMs: number;
  aiRetryBaseMs: number;
  trustProxy: number;
  roomsPerHourPerIp: number;
  writesPerMinutePerToken: number;
  minFreeDiskBytes: number;
  clientDist: string;
}

function provider(baseUrl?: string, apiKey?: string, model?: string): Provider | null {
  if (!baseUrl || !apiKey || !model) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model };
}

/** Reads settings. Error messages name the variable and never include its value. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid environment variables: ${names}`);
  }
  const values = parsed.data;
  return {
    port: values.PORT,
    dataDir: path.resolve(ROOT_DIR, values.DATA_DIR),
    allowedOrigins: values.ALLOWED_ORIGINS.split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    speech: provider(values.SPEECH_BASE_URL, values.SPEECH_API_KEY, values.SPEECH_MODEL),
    llm: provider(values.LLM_BASE_URL, values.LLM_API_KEY, values.LLM_MODEL),
    aiCallsPerRoom: values.AI_CALLS_PER_ROOM,
    aiCallsPerHour: values.AI_CALLS_PER_HOUR,
    aiConcurrency: values.AI_CONCURRENCY,
    speechMinIntervalMs: values.SPEECH_MIN_INTERVAL_MS,
    aiTimeoutMs: 20_000,
    aiRetryBaseMs: 2_000,
    trustProxy: values.TRUST_PROXY,
    roomsPerHourPerIp: values.ROOMS_PER_HOUR_PER_IP,
    writesPerMinutePerToken: 120,
    minFreeDiskBytes: MIN_FREE_DISK_BYTES,
    clientDist: path.join(ROOT_DIR, 'client', 'dist'),
  };
}
