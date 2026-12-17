// Pure trade metadata defaults, patch validation/normalization and patch application for Journal v1.
// No DOM, no Electron, no SQLite, no wall clock: timestamps are passed in by callers.
import {
  JOURNAL_PROCESS_GRADES,
  JOURNAL_REVIEW_STATUSES,
  type JournalProcessGrade,
  type JournalReviewStatus,
  type TradeMetadata,
  type TradeMetadataPatch,
} from './journal-types';

/** Validation limits for metadata strings and chip lists. */
export const TRADE_META_LIMITS = Object.freeze({
  setupMaxChars: 80,
  textMaxChars: 20_000,
  listMaxItems: 20,
  listItemMaxChars: 40,
});

const PROCESS_GRADES: ReadonlySet<string> = new Set(JOURNAL_PROCESS_GRADES);
const REVIEW_STATUSES: ReadonlySet<string> = new Set(JOURNAL_REVIEW_STATUSES);

/**
 * Default metadata for a trade with no saved review row.
 * `nowMs` defaults to 0 so analytics output stays deterministic when no row exists.
 */
export function DEFAULT_TRADE_METADATA(bookId: string, tradeId: string, nowMs = 0): TradeMetadata {
  return {
    tradeId,
    bookId,
    setup: null,
    thesis: '',
    notes: '',
    tags: [],
    mistakes: [],
    emotions: [],
    confidence: null,
    followedPlan: null,
    processGrade: null,
    reviewStatus: 'unreviewed',
    reviewedAt: null,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeSetup(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Invalid trade metadata: setup must be a string or null');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > TRADE_META_LIMITS.setupMaxChars) {
    throw new Error(
      `Invalid trade metadata: setup must be at most ${TRADE_META_LIMITS.setupMaxChars} characters`,
    );
  }
  return trimmed;
}

function normalizeTextField(field: 'thesis' | 'notes', value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid trade metadata: ${field} must be a string`);
  }
  if (value.length > TRADE_META_LIMITS.textMaxChars) {
    throw new Error(
      `Invalid trade metadata: ${field} must be at most ${TRADE_META_LIMITS.textMaxChars} characters`,
    );
  }
  return value;
}

/**
 * Trim items, drop empties, dedupe case-insensitively (first spelling wins), reject items over the
 * per-item limit, and reject lists with more than the allowed number of unique items.
 */
function normalizeStringList(field: 'tags' | 'mistakes' | 'emotions', value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid trade metadata: ${field} must be an array of strings`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw new Error(`Invalid trade metadata: ${field} items must be strings`);
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > TRADE_META_LIMITS.listItemMaxChars) {
      throw new Error(
        `Invalid trade metadata: ${field} items must be at most ${TRADE_META_LIMITS.listItemMaxChars} characters`,
      );
    }
    const folded = trimmed.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(trimmed);
  }
  if (out.length > TRADE_META_LIMITS.listMaxItems) {
    throw new Error(
      `Invalid trade metadata: ${field} must have at most ${TRADE_META_LIMITS.listMaxItems} items`,
    );
  }
  return out;
}

function normalizeConfidence(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new Error('Invalid trade metadata: confidence must be an integer 1..5 or null');
  }
  return value;
}

function normalizeFollowedPlan(value: unknown): boolean | null {
  if (value === null) return null;
  if (typeof value !== 'boolean') {
    throw new Error('Invalid trade metadata: followedPlan must be a boolean or null');
  }
  return value;
}

function normalizeProcessGrade(value: unknown): JournalProcessGrade | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !PROCESS_GRADES.has(value)) {
    throw new Error('Invalid trade metadata: processGrade must be A, B, C, D or null');
  }
  return value as JournalProcessGrade;
}

function normalizeReviewStatus(value: unknown): JournalReviewStatus {
  if (typeof value !== 'string' || !REVIEW_STATUSES.has(value)) {
    throw new Error('Invalid trade metadata: reviewStatus must be unreviewed or reviewed');
  }
  return value as JournalReviewStatus;
}

/**
 * Runtime validator/normalizer for metadata patches arriving over IPC.
 * Unknown keys are ignored; present known keys must satisfy type/length rules or an Error is thrown.
 * Keys whose value is `undefined` are treated as absent.
 */
export function normalizeTradeMetadataPatch(patch: unknown): TradeMetadataPatch {
  if (!isPlainObject(patch)) {
    throw new Error('Invalid trade metadata patch: expected an object');
  }
  const out: TradeMetadataPatch = {};

  if (hasOwn(patch, 'setup') && patch.setup !== undefined) {
    out.setup = normalizeSetup(patch.setup);
  }
  if (hasOwn(patch, 'thesis') && patch.thesis !== undefined) {
    out.thesis = normalizeTextField('thesis', patch.thesis);
  }
  if (hasOwn(patch, 'notes') && patch.notes !== undefined) {
    out.notes = normalizeTextField('notes', patch.notes);
  }
  if (hasOwn(patch, 'tags') && patch.tags !== undefined) {
    out.tags = normalizeStringList('tags', patch.tags);
  }
  if (hasOwn(patch, 'mistakes') && patch.mistakes !== undefined) {
    out.mistakes = normalizeStringList('mistakes', patch.mistakes);
  }
  if (hasOwn(patch, 'emotions') && patch.emotions !== undefined) {
    out.emotions = normalizeStringList('emotions', patch.emotions);
  }
  if (hasOwn(patch, 'confidence') && patch.confidence !== undefined) {
    out.confidence = normalizeConfidence(patch.confidence);
  }
  if (hasOwn(patch, 'followedPlan') && patch.followedPlan !== undefined) {
    out.followedPlan = normalizeFollowedPlan(patch.followedPlan);
  }
  if (hasOwn(patch, 'processGrade') && patch.processGrade !== undefined) {
    out.processGrade = normalizeProcessGrade(patch.processGrade);
  }
  if (hasOwn(patch, 'reviewStatus') && patch.reviewStatus !== undefined) {
    out.reviewStatus = normalizeReviewStatus(patch.reviewStatus);
  }

  return out;
}

/**
 * Apply an already-normalized patch to existing metadata without mutating either input.
 *
 * Review timestamp rules:
 * - moving to `reviewed` from `unreviewed` sets `reviewedAt = nowMs`;
 * - a `reviewed` patch while already reviewed preserves the existing `reviewedAt` (falling back to
 *   `nowMs` only if it was somehow null);
 * - moving to `unreviewed` clears `reviewedAt` to null;
 * - patches that do not mention `reviewStatus` leave the review state and timestamp untouched.
 *
 * `createdAt` is preserved; `updatedAt` is always set to `nowMs`.
 */
export function applyTradeMetadataPatch(
  existing: TradeMetadata,
  patch: TradeMetadataPatch,
  nowMs: number,
): TradeMetadata {
  let reviewedAt = existing.reviewedAt;
  const reviewStatus = patch.reviewStatus ?? existing.reviewStatus;
  if (patch.reviewStatus === 'reviewed') {
    reviewedAt = existing.reviewStatus === 'reviewed' ? (existing.reviewedAt ?? nowMs) : nowMs;
  } else if (patch.reviewStatus === 'unreviewed') {
    reviewedAt = null;
  }

  return {
    tradeId: existing.tradeId,
    bookId: existing.bookId,
    setup: patch.setup !== undefined ? patch.setup : existing.setup,
    thesis: patch.thesis !== undefined ? patch.thesis : existing.thesis,
    notes: patch.notes !== undefined ? patch.notes : existing.notes,
    tags: patch.tags !== undefined ? [...patch.tags] : [...existing.tags],
    mistakes: patch.mistakes !== undefined ? [...patch.mistakes] : [...existing.mistakes],
    emotions: patch.emotions !== undefined ? [...patch.emotions] : [...existing.emotions],
    confidence: patch.confidence !== undefined ? patch.confidence : existing.confidence,
    followedPlan: patch.followedPlan !== undefined ? patch.followedPlan : existing.followedPlan,
    processGrade: patch.processGrade !== undefined ? patch.processGrade : existing.processGrade,
    reviewStatus,
    reviewedAt,
    createdAt: existing.createdAt,
    updatedAt: nowMs,
  };
}
