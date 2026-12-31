import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { Config } from './config.ts';
import { AppError, badRequest } from './errors.ts';

export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 25;
const MAX_FIELD_BYTES = 10_000;
const PCM = 1;
const PCM_EXTENSIBLE = 0xfffe;

export const audioDir = (config: Pick<Config, 'dataDir'>): string =>
  path.join(config.dataDir, 'audio');
export const audioFile = (config: Pick<Config, 'dataDir'>, name: string): string =>
  path.join(audioDir(config), name);

/** Keeps the upload in memory (2 MB at most) until we know that it really is a WAV. */
export const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 20, fieldSize: MAX_FIELD_BYTES },
}).single('audio');

interface WavFormat {
  bytesPerSecond: number;
}

function readFormat(wav: Buffer, start: number, size: number): WavFormat | null {
  if (size < 16 || start + 16 > wav.length) return null;
  const format = wav.readUInt16LE(start);
  const channels = wav.readUInt16LE(start + 2);
  const sampleRate = wav.readUInt32LE(start + 4);
  const bits = wav.readUInt16LE(start + 14);
  const valid =
    (format === PCM || format === PCM_EXTENSIBLE) &&
    [1, 2].includes(channels) &&
    sampleRate >= 8000 &&
    sampleRate <= 48_000 &&
    [8, 16, 24, 32].includes(bits);
  // Worked out here, because the byte rate written in the file could be wrong.
  return valid ? { bytesPerSecond: (sampleRate * channels * bits) / 8 } : null;
}

/** Checks the content, not the name. Throws when it is not a short PCM WAV. */
export function checkWav(wav: Buffer): void {
  const invalid = badRequest('invalid_audio', 'The recording must be a WAV file (PCM).');
  if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF') throw invalid;
  if (wav.toString('latin1', 8, 12) !== 'WAVE') throw invalid;
  let format: WavFormat | null = null;
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const name = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (name === 'fmt ') format = readFormat(wav, start, size);
    if (name === 'data') {
      // Use what is really there: some recorders write a wrong size.
      const bytes = wav.length - start;
      if (!format || bytes === 0 || size === 0) throw invalid;
      if (Math.min(bytes, size) / format.bytesPerSecond > MAX_AUDIO_SECONDS) {
        throw new AppError(413, 'audio_too_long', 'The recording is longer than 25 seconds.');
      }
      return;
    }
    offset = start + size + (size % 2);
  }
  throw invalid;
}

/** Saves under a random name. The uploaded name is never used. */
export function saveAudio(config: Config, wav: Buffer): string {
  const name = `${randomUUID()}.wav`;
  writeFileSync(audioFile(config, name), wav, { flag: 'wx' });
  return name;
}

export function deleteAudio(config: Config, names: readonly string[]): void {
  for (const name of names) rmSync(audioFile(config, name), { force: true });
}
