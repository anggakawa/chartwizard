import { expect, it } from 'vitest';
import { DRAW_GROUPS, groupTools, parseGroupMemory, rememberTool, shownTool } from '../../../src/renderer/chart/draw-groups';
import { TOOLS } from '../../../src/renderer/chart/drawings';

it('puts every tool in exactly one group, in toolbar order', () => {
  expect(DRAW_GROUPS.flatMap(g => groupTools(g.id).map(t => t.id))).toEqual(TOOLS.map(t => t.id));
});

it('shows the active tool on its group, else the one last used there, else the group’s first', () => {
  expect(shownTool('fib', {}, null)).toBe('fib');
  expect(shownTool('fib', { fib: 'fibext' }, null)).toBe('fibext');
  expect(shownTool('fib', { fib: 'fibext' }, 'fib')).toBe('fib');
  expect(shownTool('lines', { lines: 'ray' }, 'fibext')).toBe('ray');
});

it('remembers a picked tool under its group, and keeps the same object when nothing changes', () => {
  const m = rememberTool({}, 'hray');
  expect(m).toEqual({ lines: 'hray' });
  expect(rememberTool(m, 'hray')).toBe(m);
  expect(rememberTool(m, null)).toBe(m);
  expect(rememberTool(m, 'longpos')).toEqual({ lines: 'hray', measure: 'longpos' });
});

it('reads back only a tool that belongs to its group', () => {
  expect(parseGroupMemory({ lines: 'ray', fib: 'trend', shapes: 'nope', measure: 'range', other: 'x' })).toEqual({ lines: 'ray', measure: 'range' });
  expect(parseGroupMemory(null)).toEqual({});
  expect(parseGroupMemory('lines')).toEqual({});
});
