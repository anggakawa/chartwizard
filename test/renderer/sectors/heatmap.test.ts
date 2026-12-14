import { describe, expect, it } from 'vitest';
import { cellColor, cellValue, columnScale, sortSectors } from '../../../src/renderer/sectors/heatmap';
import { returns, sector } from './fixtures';

const IHSG = returns({ m1: -10, w1: null });

describe('heatmap', () => {
  it('shows absolute returns or the excess over IHSG', () => {
    expect(cellValue(returns({ m1: -4 }), IHSG, 'm1', 'abs')).toBe(-4);
    expect(cellValue(returns({ m1: -4 }), IHSG, 'm1', 'rel')).toBe(6);
    expect(cellValue(returns({ w1: 2 }), IHSG, 'w1', 'rel')).toBeNull();
    expect(cellValue(returns(), IHSG, 'm1', 'abs')).toBeNull();
  });

  it('scales each column by its largest absolute value, ignoring nulls', () => {
    const rows = [sector('A', { returns: returns({ m1: -4 }) }), sector('B', { returns: returns({ m1: -13 }) }), sector('C')];
    expect(columnScale(rows, IHSG, 'm1', 'abs')).toBe(13);
    expect(columnScale(rows, IHSG, 'm1', 'rel')).toBe(6);
    expect(columnScale([sector('C')], IHSG, 'm1', 'abs')).toBe(0);
  });

  it('colours by sign with intensity by size', () => {
    expect(cellColor(5, 10)).toBe('rgba(38, 166, 154, 0.33)');
    expect(cellColor(-10, 10)).toBe('rgba(239, 83, 80, 0.58)');
    expect(cellColor(null, 10)).toBe('transparent');
    expect(cellColor(1, 0)).toBe('transparent');
  });

  it('sorts with too-few sectors last, then missing values, ties by name', () => {
    const rows = [
      sector('Tiny', { tooFew: true, returns: returns({ m1: 50 }) }),
      sector('Empty'),
      sector('Beta', { returns: returns({ m1: -4 }) }),
      sector('Alpha', { returns: returns({ m1: -4 }) }),
      sector('Gamma', { returns: returns({ m1: 1 }) }),
    ];
    expect(sortSectors(rows, IHSG, { key: 'm1', dir: 'desc' }, 'rel').map(s => s.sector)).toEqual(['Gamma', 'Alpha', 'Beta', 'Empty', 'Tiny']);
    expect(sortSectors(rows, IHSG, { key: 'm1', dir: 'asc' }, 'rel').map(s => s.sector)).toEqual(['Alpha', 'Beta', 'Gamma', 'Empty', 'Tiny']);
    expect(sortSectors(rows, IHSG, { key: 'sector', dir: 'asc' }, 'rel').map(s => s.sector)).toEqual(['Alpha', 'Beta', 'Empty', 'Gamma', 'Tiny']);
  });
});
