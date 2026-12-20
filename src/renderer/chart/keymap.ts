// Declarative KeymapManager & Command Palette filtering (inspired by Vela UI's KeymapManager). Pure: no DOM, no React.

export type ShortcutId =
  | 'palette'
  | 'indicators'
  | 'objects'
  | 'magnet'
  | 'patterns'
  | 'paper'
  | 'replay'
  | 'watch:prev'
  | 'watch:next'
  | 'sidebar:watchlist'
  | 'sidebar:patterns'
  | 'tool:trend'
  | 'tool:hline'
  | 'tool:fib'
  | 'tool:channel'
  | 'tool:longpos'
  | 'tool:shortpos'
  | 'tool:smc';

export type ShortcutDef = {
  id: ShortcutId;
  label: string;
  hint: string;
  key: string;
  alt?: boolean;
  mod?: boolean;
};

export type KeyEventLike = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

export const SHORTCUTS: readonly ShortcutDef[] = [
  { id: 'palette', label: 'Command palette', hint: 'Ctrl+K', key: 'k', mod: true },
  { id: 'indicators', label: 'Indicators', hint: 'Alt+I', key: 'i', alt: true },
  { id: 'objects', label: 'Object tree', hint: 'Alt+O', key: 'o', alt: true },
  { id: 'magnet', label: 'Toggle magnet', hint: 'Alt+M', key: 'm', alt: true },
  { id: 'patterns', label: 'Show or hide the pattern drawings', hint: 'Alt+A', key: 'a', alt: true },
  { id: 'paper', label: 'Toggle paper trading', hint: 'Alt+P', key: 'p', alt: true },
  { id: 'replay', label: 'Toggle bar replay', hint: 'Alt+R', key: 'r', alt: true },
  { id: 'watch:prev', label: 'Previous watchlist symbol', hint: 'Alt+[', key: '[', alt: true },
  { id: 'watch:next', label: 'Next watchlist symbol', hint: 'Alt+]', key: ']', alt: true },
  { id: 'sidebar:watchlist', label: 'Show Watchlist tab', hint: 'W', key: 'w' },
  { id: 'sidebar:patterns', label: 'Show Patterns tab', hint: 'P', key: 'p' },
  { id: 'tool:trend', label: 'Trend line', hint: 'Alt+T', key: 't', alt: true },
  { id: 'tool:hline', label: 'Horizontal line', hint: 'Alt+H', key: 'h', alt: true },
  { id: 'tool:fib', label: 'Fib retracement', hint: 'Alt+F', key: 'f', alt: true },
  { id: 'tool:channel', label: 'Parallel channel', hint: 'Alt+C', key: 'c', alt: true },
  { id: 'tool:longpos', label: 'Long position (R:R)', hint: 'Alt+L', key: 'l', alt: true },
  { id: 'tool:shortpos', label: 'Short position (R:R)', hint: 'Alt+S', key: 's', alt: true },
  { id: 'tool:smc', label: 'FVG / Order block zone', hint: 'Alt+B', key: 'b', alt: true },
];

/** Matches a keyboard event against registered shortcuts; returns null when none match. */
export function matchShortcut(e: KeyEventLike): ShortcutId | null {
  if (e.shiftKey) return null;
  const k = e.key.toLowerCase();
  const hasMod = e.ctrlKey || e.metaKey;
  for (const s of SHORTCUTS) {
    if (s.key !== k) continue;
    if (!!s.mod !== hasMod) continue;
    if (!!s.alt !== e.altKey) continue;
    return s.id;
  }
  return null;
}

export type CommandGroup = 'Actions' | 'Add-ons' | 'Symbols' | 'Timeframes' | 'Chart Type' | 'Indicators' | 'Drawing Tools';

export type CommandItem = {
  id: string;
  group: CommandGroup;
  label: string;
  detail?: string;
  shortcut?: string;
  keywords?: string;
  run(): void;
};

/** Scores how well `item` matches normalized query `q` (lower = better; -1 = no match). */
function matchScore(item: CommandItem, q: string): number {
  const label = item.label.toLowerCase();
  if (label === q) return 0;
  if (label.startsWith(q)) return 1;
  if (label.includes(q)) return 2;
  const detail = (item.detail ?? '').toLowerCase();
  if (detail.startsWith(q)) return 3;
  if (detail.includes(q)) return 4;
  const kw = `${item.group} ${item.keywords ?? ''}`.toLowerCase();
  if (kw.includes(q)) return 5;
  return -1;
}

/** Filters and ranks command palette items for `query`, capping at `limit` results. */
export function filterCommands(query: string, items: readonly CommandItem[], limit = 24): CommandItem[] {
  const q = query.trim().toLowerCase();
  if (q === '') return items.slice(0, limit);
  const scored: { item: CommandItem; score: number; idx: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const score = matchScore(items[i], q);
    if (score >= 0) scored.push({ item: items[i], score, idx: i });
  }
  scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
  return scored.slice(0, limit).map(s => s.item);
}
