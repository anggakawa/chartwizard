// Pure validation/normalization helpers for Journal v2 playbooks and per-trade checklists.
// No DOM, no Electron, no SQLite, no wall clock.
import type {
  PlaybookChecklistItem,
  PlaybookInput,
  TradeChecklistInput,
  TradeChecklistItem,
} from './journal-v2-types';

/** Validation limits for playbook and trade checklist inputs. */
export const PLAYBOOK_LIMITS = Object.freeze({
  nameMaxChars: 80,
  descriptionMaxChars: 500,
  idMaxChars: 64,
  checklistMaxItems: 20,
  checklistItemMaxChars: 160,
  tradeChecklistMaxItems: 50,
  tradeChecklistItemIdMaxChars: 160,
  tradeChecklistItemLabelMaxChars: 160,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizePlaybookDescription(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new Error('Invalid playbook: description must be a string');
  }
  if (value.length > PLAYBOOK_LIMITS.descriptionMaxChars) {
    throw new Error(
      `Invalid playbook: description must be at most ${PLAYBOOK_LIMITS.descriptionMaxChars} characters`,
    );
  }
  return value;
}

function normalizePlaybookChecklist(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid playbook: checklist must be an array of strings');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw new Error('Invalid playbook: checklist items must be strings');
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > PLAYBOOK_LIMITS.checklistItemMaxChars) {
      throw new Error(
        `Invalid playbook: checklist items must be at most ${PLAYBOOK_LIMITS.checklistItemMaxChars} characters`,
      );
    }
    const folded = trimmed.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(trimmed);
  }
  if (out.length > PLAYBOOK_LIMITS.checklistMaxItems) {
    throw new Error(
      `Invalid playbook: checklist must have at most ${PLAYBOOK_LIMITS.checklistMaxItems} items`,
    );
  }
  return out;
}

function normalizePlaybookId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new Error('Invalid playbook: id must be a non-empty string');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Invalid playbook: id must be a non-empty string');
  }
  if (trimmed.length > PLAYBOOK_LIMITS.idMaxChars) {
    throw new Error(`Invalid playbook: id must be at most ${PLAYBOOK_LIMITS.idMaxChars} characters`);
  }
  return trimmed;
}

/** Runtime validator/normalizer for playbook inputs arriving over IPC or the repository layer. */
export function normalizePlaybookInput(raw: unknown): PlaybookInput {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid playbook: expected an object');
  }
  if (typeof raw.name !== 'string') {
    throw new Error('Invalid playbook: name must be a non-empty string');
  }
  const name = raw.name.trim();
  if (name.length === 0) {
    throw new Error('Invalid playbook: name must be a non-empty string');
  }
  if (name.length > PLAYBOOK_LIMITS.nameMaxChars) {
    throw new Error(`Invalid playbook: name must be at most ${PLAYBOOK_LIMITS.nameMaxChars} characters`);
  }

  const description = normalizePlaybookDescription(raw.description);
  const checklist = normalizePlaybookChecklist(raw.checklist);

  const out: PlaybookInput = { name, description, checklist };
  if (hasOwn(raw, 'id') && raw.id !== undefined) {
    out.id = normalizePlaybookId(raw.id);
  }
  return out;
}

/** Deterministic checklist item ids (`item-1`, `item-2`, ...) with trimmed labels. */
export function checklistItemsFromLabels(labels: readonly string[]): PlaybookChecklistItem[] {
  return labels.map((label, index) => ({ id: `item-${index + 1}`, label: label.trim() }));
}

function normalizeRequiredId(field: 'bookId' | 'tradeId', value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid trade checklist: ${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`Invalid trade checklist: ${field} must be a non-empty string`);
  }
  return trimmed;
}

function normalizePlaybookRef(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Invalid trade checklist: playbookId must be a non-empty string or null');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Invalid trade checklist: playbookId must be a non-empty string or null');
  }
  return trimmed;
}

function normalizeTradeChecklistItem(raw: unknown, index: number): TradeChecklistItem {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid trade checklist: items[${index}] must be an object`);
  }
  if (typeof raw.id !== 'string') {
    throw new Error(`Invalid trade checklist: items[${index}].id must be a non-empty string`);
  }
  const id = raw.id.trim();
  if (id.length === 0) {
    throw new Error(`Invalid trade checklist: items[${index}].id must be a non-empty string`);
  }
  if (id.length > PLAYBOOK_LIMITS.tradeChecklistItemIdMaxChars) {
    throw new Error(
      `Invalid trade checklist: items[${index}].id must be at most ${PLAYBOOK_LIMITS.tradeChecklistItemIdMaxChars} characters`,
    );
  }
  if (typeof raw.label !== 'string') {
    throw new Error(`Invalid trade checklist: items[${index}].label must be a non-empty string`);
  }
  const label = raw.label.trim();
  if (label.length === 0) {
    throw new Error(`Invalid trade checklist: items[${index}].label must be a non-empty string`);
  }
  if (label.length > PLAYBOOK_LIMITS.tradeChecklistItemLabelMaxChars) {
    throw new Error(
      `Invalid trade checklist: items[${index}].label must be at most ${PLAYBOOK_LIMITS.tradeChecklistItemLabelMaxChars} characters`,
    );
  }
  if (typeof raw.checked !== 'boolean') {
    throw new Error(`Invalid trade checklist: items[${index}].checked must be a boolean`);
  }
  return { id, label, checked: raw.checked };
}

/** Runtime validator/normalizer for per-trade checklist snapshots. */
export function normalizeTradeChecklistInput(raw: unknown): TradeChecklistInput {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid trade checklist: expected an object');
  }
  const bookId = normalizeRequiredId('bookId', raw.bookId);
  const tradeId = normalizeRequiredId('tradeId', raw.tradeId);
  const playbookId = normalizePlaybookRef(raw.playbookId);

  if (!Array.isArray(raw.items)) {
    throw new Error('Invalid trade checklist: items must be an array');
  }
  if (raw.items.length > PLAYBOOK_LIMITS.tradeChecklistMaxItems) {
    throw new Error(
      `Invalid trade checklist: items must have at most ${PLAYBOOK_LIMITS.tradeChecklistMaxItems} items`,
    );
  }
  const seen = new Set<string>();
  const items: TradeChecklistItem[] = [];
  for (let i = 0; i < raw.items.length; i += 1) {
    const item = normalizeTradeChecklistItem(raw.items[i], i);
    if (seen.has(item.id)) {
      throw new Error(`Invalid trade checklist: duplicate item id "${item.id}"`);
    }
    seen.add(item.id);
    items.push(item);
  }

  return { bookId, tradeId, playbookId, items };
}
