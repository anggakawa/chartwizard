// Pure, deterministic, evidence-based trade review suggestions for Journal v2.
// No AI, no DOM, no Electron, no SQLite, no wall clock.
import type { JournalTradeRow } from './journal-types';
import type { ReviewSuggestion } from './journal-v2-types';

function normalizedList(values: readonly string[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const raw of values ?? []) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length > 0) set.add(trimmed);
  }
  return set;
}

function setupToTagSlug(setup: string): string {
  return setup.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 40);
}

/**
 * Build deterministic review suggestions that only reference fields the review UI can apply
 * (metadata `mistakes` and `tags` arrays).
 *
 * Preferred order (max 5):
 *  1. null R multiple -> mistake "no stop"
 *  2. realized net P&L < 50% of a positive MFE -> mistake "early exit"
 *  3. holdingDays === 0 -> tag "intraday"
 *  4. manual exit at a loss -> tag "manual exit"
 *  5. non-empty setup -> tag slugged from the setup name
 *
 * A suggestion is skipped when the matching metadata array already contains its value
 * (case-insensitive, trimmed) and all suggestions are unique by kind + value. For the setup-derived
 * tag, values that collide with any already-suggested value are also skipped. The input trade is
 * never mutated.
 */
export function buildTradeReviewSuggestions(trade: JournalTradeRow): ReviewSuggestion[] {
  const mistakes = normalizedList(trade.meta?.mistakes);
  const tags = normalizedList(trade.meta?.tags);
  const suggestions: ReviewSuggestion[] = [];
  const seenKeys = new Set<string>();
  const suggestedValues = new Set<string>();

  const add = (suggestion: ReviewSuggestion): void => {
    if (suggestions.length >= 5) return;
    const key = `${suggestion.kind}:${suggestion.value.toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    suggestedValues.add(suggestion.value.toLowerCase());
    suggestions.push(suggestion);
  };

  // a. Missing initial stop / R multiple.
  if (trade.rMultiple === null && !mistakes.has('no stop')) {
    add({
      id: 'mistake:no stop',
      kind: 'mistake',
      value: 'no stop',
      label: 'Tag "no stop"',
      reason: 'No initial stop was recorded for this trade.',
      evidence: 'R multiple unavailable',
      confidence: 'medium',
    });
  }

  // b. Left most of the favorable excursion on the table.
  if (
    trade.mfe !== null &&
    trade.mfe > 0 &&
    trade.netPnl < trade.mfe * 0.5 &&
    !mistakes.has('early exit')
  ) {
    add({
      id: 'mistake:early exit',
      kind: 'mistake',
      value: 'early exit',
      label: 'Tag "early exit"',
      reason: 'Realized less than half of the maximum favorable excursion.',
      evidence: `MFE ${trade.mfe.toFixed(2)} vs net ${trade.netPnl.toFixed(2)}`,
      confidence: 'medium',
    });
  }

  // c. Same-day round trip.
  if (trade.holdingDays === 0 && !tags.has('intraday')) {
    add({
      id: 'tag:intraday',
      kind: 'tag',
      value: 'intraday',
      label: 'Tag "intraday"',
      reason: 'Opened and closed on the same day.',
      evidence: 'Holding days: 0',
      confidence: 'high',
    });
  }

  // d. Discretionary losing exit.
  if (trade.exitReason === 'manual' && trade.netPnl < 0 && !tags.has('manual exit')) {
    add({
      id: 'tag:manual exit',
      kind: 'tag',
      value: 'manual exit',
      label: 'Tag "manual exit"',
      reason: 'Loss closed manually rather than by stop or target.',
      evidence: `Manual exit, net ${trade.netPnl.toFixed(2)}`,
      confidence: 'low',
    });
  }

  // e. Reuse the setup name as a filterable tag.
  const rawSetup = trade.meta?.setup ?? '';
  if (rawSetup.trim().length > 0) {
    const slug = setupToTagSlug(rawSetup);
    if (
      slug.length > 0 &&
      !tags.has(slug) &&
      !suggestedValues.has(slug) &&
      !seenKeys.has(`tag:${slug}`)
    ) {
      add({
        id: `tag:${slug}`,
        kind: 'tag',
        value: slug,
        label: `Tag "${slug}"`,
        reason: 'Use the setup name as a tag for consistent filtering.',
        evidence: `Setup: ${rawSetup}`,
        confidence: 'medium',
      });
    }
  }

  return suggestions;
}
