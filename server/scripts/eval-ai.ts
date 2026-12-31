// Scores the real LLM on 12 sentences. Usage: npm run eval:ai
// The expected answers stay in this file. They are never sent to the model or used by the app.
import type { Proposal } from '../../shared/types.ts';
import { extract, type ExtractionInput } from '../src/ai/extraction.ts';
import { createExtractionLlm } from '../src/ai/worker.ts';
import { ENTRANCES, missing, print, setup } from './ai-setup.ts';

type Expected = { [K in keyof Proposal]?: Proposal[K] | RegExp };
interface EvalCase {
  language: string;
  message: string;
  knownPlace?: string;
  expected: Expected;
}

const CASES: EvalCase[] = [
  {
    language: 'Hinglish',
    message: 'Hum flat 204 mein hain, paani andar aa raha hai, please bachao',
    expected: { kind: 'new_request', need: 'evacuation', place: /204/ },
  },
  {
    language: 'Hinglish',
    message: 'Ab terrace par hain, paani badh raha hai.',
    knownPlace: 'Flat 204',
    expected: { kind: 'household_update', place: /terrace|roof/i, condition: /ris|increas/i },
  },
  {
    language: 'Hinglish',
    message: 'East gate par ped gira hai, van nahi aa sakti.',
    expected: { kind: 'access_report', accessPointId: 'ap_east', transportMode: 'van', accessStatus: 'blocked' },
  },
  {
    language: 'Hinglish, negation',
    message: 'Paani nahi badh raha, hum wahin hain',
    knownPlace: 'Flat 204',
    expected: { kind: 'household_update', condition: /\b(not|no longer|stable|stopped|isn't)\b/i },
  },
  {
    language: 'Hindi',
    message: 'पश्चिम गेट खुल गया है, अब गाड़ी आ सकती है',
    expected: { kind: 'access_report', accessPointId: 'ap_west', accessStatus: 'clear' },
  },
  {
    language: 'Hindi',
    message: 'दादी को साँस लेने में तकलीफ है, फ्लैट ३०५, जल्दी डॉक्टर भेजिए',
    expected: { kind: 'new_request', need: 'medical', place: /305/ },
  },
  {
    language: 'Hindi, negation',
    message: 'हम अब 204 में नहीं हैं, तीसरी मंज़िल पर आ गए हैं',
    knownPlace: 'Flat 204',
    expected: { kind: 'household_update', place: /third|3rd|floor 3/i },
  },
  {
    language: 'Marathi',
    message: 'आम्हाला प्यायला पाणी नाही, फ्लॅट १०२ मध्ये आहोत',
    expected: { kind: 'new_request', need: 'water', place: /102/ },
  },
  {
    language: 'Marathi',
    message: 'पूर्वेकडील गेटवर पाणी साचलंय, चालत जाता येत नाही',
    expected: { kind: 'access_report', accessPointId: 'ap_east', transportMode: 'foot', accessStatus: 'blocked' },
  },
  {
    language: 'English',
    message: 'We are at flat 110 and have had no food since last night',
    expected: { kind: 'new_request', need: 'food', place: /110/, timePhrase: /last night/i },
  },
  {
    language: 'English, unclear',
    message: 'Hello?? is anyone there',
    expected: { kind: 'unclear', need: null, place: null, accessPointId: null },
  },
  {
    language: 'English, unclear entrance',
    message: 'The gate is blocked, a wall has fallen',
    expected: { kind: 'access_report', accessPointId: null, accessStatus: 'blocked', uncertain: true },
  },
];

const matches = (actual: unknown, expected: unknown): boolean =>
  expected instanceof RegExp
    ? typeof actual === 'string' && expected.test(actual)
    : actual === expected;

function toInput({ message, knownPlace }: EvalCase): ExtractionInput {
  return {
    message,
    currentCase: knownPlace
      ? { place: knownPlace, condition: null, need: 'evacuation', accessPointId: 'ap_east' }
      : null,
    entrances: ENTRANCES.map((entrance) => ({ ...entrance, aliases: [...entrance.aliases] })),
  };
}

const { config, options } = setup();
if (!config.llm) {
  print(missing('LLM'));
  process.exit(1);
}
const llm = createExtractionLlm(config.llm);
let correct = 0;
let total = 0;
for (const [i, sample] of CASES.entries()) {
  const facts = Object.entries(sample.expected);
  total += facts.length;
  try {
    const answer = await extract(llm, toInput(sample), options);
    const wrong = facts.filter(([key, want]) => !matches(answer[key as keyof Proposal], want));
    correct += facts.length - wrong.length;
    print(`${i + 1}. ${sample.language}: ${facts.length - wrong.length}/${facts.length}`);
    for (const [key, want] of wrong) {
      print(`   ${key}: expected ${String(want)}, got ${JSON.stringify(answer[key as keyof Proposal])}`);
    }
  } catch (error) {
    print(`${i + 1}. ${sample.language}: 0/${facts.length}, ${error instanceof Error ? error.message : 'failed'}`);
  }
}
print(`Correct facts: ${correct} of ${total}`);
