import { expect, it } from 'vitest';
import { filterCommands, matchShortcut, type CommandItem } from '../../../src/renderer/chart/keymap';

const ev = (key: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

it('matchShortcut recognizes Ctrl/Cmd+K and Alt shortcuts while ignoring shifted or bare keys', () => {
  expect(matchShortcut(ev('k', { ctrlKey: true }))).toBe('palette');
  expect(matchShortcut(ev('K', { metaKey: true }))).toBe('palette');
  expect(matchShortcut(ev('i', { altKey: true }))).toBe('indicators');
  expect(matchShortcut(ev('o', { altKey: true }))).toBe('objects');
  expect(matchShortcut(ev('h', { altKey: true }))).toBe('tool:hline');
  expect(matchShortcut(ev('l', { altKey: true }))).toBe('tool:longpos');
  expect(matchShortcut(ev('k'))).toBeNull();
  expect(matchShortcut(ev('k', { ctrlKey: true, shiftKey: true }))).toBeNull();
});

it('filterCommands ranks exact and prefix matches above substring and keyword matches', () => {
  const noop = () => {};
  const items: CommandItem[] = [
    { id: '1', group: 'Indicators', label: 'Relative Strength Index', detail: 'Momentum', keywords: 'rsi', run: noop },
    { id: '2', group: 'Symbols', label: 'BBCA', detail: 'Bank Central Asia', run: noop },
    { id: '3', group: 'Chart Type', label: 'Heikin Ashi', keywords: 'style', run: noop },
    { id: '4', group: 'Indicators', label: 'Stochastic RSI', detail: 'Momentum', run: noop },
  ];
  expect(filterCommands('bbca', items).map(i => i.id)).toEqual(['2']);
  expect(filterCommands('heikin', items).map(i => i.id)).toEqual(['3']);
  // "Stochastic RSI" matches in label (score 2) before "Relative Strength Index" which matches in keywords (score 5)
  expect(filterCommands('rsi', items).map(i => i.id)).toEqual(['4', '1']);
  expect(filterCommands('', items, 2)).toHaveLength(2);
});

it('Alt+A is the pattern drawings switch', () => {
  expect(matchShortcut(ev('a', { altKey: true }))).toBe('patterns');
  expect(matchShortcut(ev('a'))).toBeNull();
});

it('recognizes trader workflow shortcuts for paper trading, bar replay, watchlist stepping, and sidebar tabs', () => {
  expect(matchShortcut(ev('p', { altKey: true }))).toBe('paper');
  expect(matchShortcut(ev('r', { altKey: true }))).toBe('replay');
  expect(matchShortcut(ev('[', { altKey: true }))).toBe('watch:prev');
  expect(matchShortcut(ev(']', { altKey: true }))).toBe('watch:next');
  expect(matchShortcut(ev('w'))).toBe('sidebar:watchlist');
  expect(matchShortcut(ev('p'))).toBe('sidebar:patterns');
  expect(matchShortcut(ev('x'))).toBeNull();
});
