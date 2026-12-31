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

function mentions(text: string, place: string | null): boolean {
  const wanted = placeWords(place ?? '');
  return wanted.size > 0 && wanted.isSubsetOf(placeWords(text));
}

const samePlace = (a: string, b: string | null): boolean =>
  b !== null && (mentions(a, b) || mentions(b, a));

function matchesEarlierPlace(
  report: ReportRow,
  suggestedPlace: string | null,
  versions: readonly CaseVersionRow[],
): boolean {
  const current = versions.at(-1);
  if (!current) return false;
  // Without a suggestion (manual mode), look for the earlier place in the message itself.
  const text = [report.original_text, report.transcript].filter(Boolean).join(' ');
  const matches = suggestedPlace
    ? (place: string | null) => samePlace(suggestedPlace, place)
    : (place: string | null) => mentions(text, place);
  return !matches(current.place) && versions.slice(0, -1).some((v) => matches(v.place));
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
  const current = aboutEntrance ? relatedWarning?.observed_at : versions.at(-1)?.observed_at;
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
