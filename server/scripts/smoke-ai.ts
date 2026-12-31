// Real calls to your AI providers. Usage: npm run smoke:ai -- [path/to/recording.wav]
import { readFileSync } from 'node:fs';
import { extract } from '../src/ai/extraction.ts';
import { createSpeech } from '../src/ai/speech.ts';
import { createExtractionLlm } from '../src/ai/worker.ts';
import { checkWav } from '../src/audio.ts';
import { ENTRANCES, missing, print, setup } from './ai-setup.ts';

const SENTENCE = 'East gate par ped gira hai, van nahi aa sakti.';

const { config, options } = setup();
const wavPath = process.argv[2];
let failed = false;

async function step(name: string, run: () => Promise<unknown>): Promise<unknown> {
  const started = Date.now();
  try {
    const result = await run();
    print(`${name}: OK in ${Date.now() - started} ms`);
    print(JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    failed = true;
    print(`${name}: FAILED, ${error instanceof Error ? error.message : 'unknown error'}`);
    return undefined;
  }
}

let message = SENTENCE;
if (wavPath) {
  const { speech } = config;
  if (speech) {
    const text = await step('Speech', () => {
      const wav = readFileSync(wavPath);
      checkWav(wav);
      return createSpeech(speech, 0).transcribe(new Uint8Array(wav), options);
    });
    if (typeof text === 'string') message = text;
  } else {
    failed = true;
    print(`Speech: ${missing('SPEECH')}`);
  }
} else {
  print('Speech: NOT TESTED, no WAV file given.');
}

const { llm } = config;
if (llm) {
  const input = { message, currentCase: null, entrances: ENTRANCES.map((e) => ({ ...e, aliases: [...e.aliases] })) };
  await step('LLM', () => extract(createExtractionLlm(llm), input, options));
} else {
  failed = true;
  print(`LLM: ${missing('LLM')}`);
}
process.exitCode = failed ? 1 : 0;
