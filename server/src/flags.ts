import type { Proposal, ReportForm, ReviewFlag } from '../../shared/types.ts';
import type { CaseVersionRow, ReportRow, WarningRow } from './rows.ts';

const FILLER_WORDS = new Set([
  ...['flat', 'apartment', 'apt', 'room', 'no', 'number', 'the', 'in', 'on', 'at'],
  ...['फ्लैट', 'फ्लॅट', 'नंबर', 'नं'],
]);
const DEVANAGARI_ZERO = 0x0966;

/** "Flat no. २०४" and "204" both become {"204"}. */
function placeWords(text: string): Set<string> {
  const words = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - DEVANAGARI_ZERO))
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word && !FILLER_WORDS.has(word));
  return new Set(words);
}

/** Sync compares every open report with every version, so each version is split only once. */
const versionWords = new WeakMap<CaseVersionRow, Set<string>>();
function wordsOf(version: CaseVersionRow): Set<string> {
  const words = versionWords.get(version) ?? placeWords(version.place ?? '');
  versionWords.set(version, words);
  return words;
}

const mentions = (text: Set<string>, place: Set<string>): boolean =>
  place.size > 0 && place.isSubsetOf(text);

function matchesEarlierPlace(
  report: ReportRow,
  suggestedPlace: string | null,
  versions: readonly CaseVersionRow[],
): boolean {
  const current = versions.at(-1);
  if (!current) return false;
  // Without a suggestion (manual mode), look for the earlier place in the message itself.
  const text = suggestedPlace ?? [report.original_text, report.transcript].filter(Boolean).join(' ');
  const words = placeWords(text);
  const matches = (version: CaseVersionRow): boolean => {
    const place = wordsOf(version);
    return mentions(words, place) || (suggestedPlace !== null && mentions(place, words));
  };
  return !matches(current) && versions.slice(0, -1).some(matches);
}

const isOlder = (observed: string | null, current: string | null | undefined): boolean =>
  Boolean(observed && current && Date.parse(observed) < Date.parse(current));

/** Hints for the coordinator. `versions` is oldest first and belongs to the report's case. */
export function reviewFlags(
  report: ReportRow,
  proposal: Proposal | null,
  form: ReportForm | null,
  versions: readonly CaseVersionRow[],
  relatedWarning: WarningRow | undefined,
): ReviewFlag[] {
  if (report.review_status !== 'pending') return [];
  const aboutEntrance = proposal?.kind === 'access_report';
  // Some versions have no time, so compare with the last one that has.
  const lastSeen = versions.findLast((version) => version.observed_at !== null)?.observed_at;
  const current = aboutEntrance ? relatedWarning?.observed_at : lastSeen;
  const suggestedPlace = proposal ? proposal.place : (form?.place ?? null);
  const checks: [ReviewFlag, boolean][] = [
    ['older_than_current', isOlder(report.observed_at, current)],
    [
      'matches_earlier_place',
      !aboutEntrance && matchesEarlierPlace(report, suggestedPlace, versions),
    ],
    ['time_unknown', report.observed_at === null],
  ];
  return checks.filter(([, on]) => on).map(([flag]) => flag);
}
