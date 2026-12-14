import { describe, expect, it } from 'vitest';
import {
  filterRotation, isPositivePhase, momentumLabel, rotationRow, sortRotation, type RotationRow,
} from '../../../src/renderer/sectors/rotation-view';
import type { Quadrant, RrgPoint } from '../../../src/shared/sectors';
import { sector } from './fixtures';

/** A sector whose Daily tail is these (ratio, momentum) points, with the quadrant of the last one. */
function withTail(name: string, pts: [number, number][], quadrant: Quadrant) {
  const D: RrgPoint[] = pts.map(([ratio, momentum], i) => ({ date: 20261001 + i, ratio, momentum }));
  return sector(name, { rrg: { D, W: [] }, quadrant: { D: quadrant, W: null } });
}

describe('momentumLabel', () => {
  it('bands momentum − 100 at ±1', () => {
    expect(momentumLabel(1)).toBe('Gaining fast');
    expect(momentumLabel(0.99)).toBe('Gaining');
    expect(momentumLabel(0)).toBe('Gaining');
    expect(momentumLabel(-0.01)).toBe('Losing ground');
    expect(momentumLabel(-1)).toBe('Losing fast');
  });
});

describe('rotationRow', () => {
  it('reads vs Market, momentum and the latest step', () => {
    const r = rotationRow(withTail('A', [[101, 100.5], [102, 101], [102.5, 101.5]], 'leading'), 'D')!;
    expect(r).toMatchObject({ sector: 'A', quadrant: 'leading', ratio: 102.5, momentum: 101.5, momentumLabel: 'Gaining fast', heading: '↗' });
    expect(r.vsMarket).toBeCloseTo(2.5, 10);
  });

  it.each([
    [[[101, 101], [102, 100.5]], '↘'],
    [[[101, 101], [100.5, 100.5]], '↙'],
    [[[101, 101], [100.5, 101.5]], '↖'],
  ] as [[number, number][], string][])('points the arrow along the last step %#', (pts, arrow) => {
    expect(rotationRow(withTail('A', pts, 'leading'), 'D')!.heading).toBe(arrow);
  });

  it('is Fast when the last step is at least the tail’s average step, else Slow', () => {
    expect(rotationRow(withTail('A', [[101, 101], [101.1, 101], [103, 101]], 'leading'), 'D')!.speed).toBe('Fast');
    expect(rotationRow(withTail('A', [[101, 101], [103, 101], [103.1, 101]], 'leading'), 'D')!.speed).toBe('Slow');
  });

  it('has no move with a single point', () => {
    expect(rotationRow(withTail('A', [[101, 101]], 'leading'), 'D')).toMatchObject({ heading: null, speed: null, step: null });
  });

  it('calls a quadrant entered within the last 2 points rotating into it', () => {
    expect(rotationRow(withTail('A', [[99, 101], [100.5, 101], [101, 101.2]], 'leading'), 'D')!.phase).toBe('Rotating → Leading');
    expect(rotationRow(withTail('A', [[99, 101], [101, 101], [102, 101.2], [103, 101.4]], 'leading'), 'D')!.phase).toBe('Gaining momentum');
    expect(rotationRow(withTail('A', [[101, 99], [99, 99.5], [98.5, 99.4]], 'lagging'), 'D')!.phase).toBe('Rotating → Lagging');
  });

  it.each([
    ['leading', [[103, 102], [104, 102.5], [105, 103]], 'Gaining momentum'],
    ['leading', [[103, 103], [104, 102.5], [104.5, 102]], 'Fading'],
    ['weakening', [[103, 99], [102.5, 98.5], [102, 98.8]], 'Recovering'],
    ['weakening', [[103, 99], [102.5, 98.8], [102, 98.5]], 'Deteriorating'],
    ['lagging', [[97, 98], [96.5, 97.5], [96.6, 97.8]], 'Bottoming'],
    ['lagging', [[97, 98], [96.5, 97.8], [96, 97.5]], 'Sinking'],
    ['improving', [[97, 101], [97.5, 101.5], [98, 102]], 'Gaining momentum'],
    ['improving', [[97, 102], [97.5, 101.5], [98, 101]], 'Stalling'],
  ] as [Quadrant, [number, number][], string][])('in %s, %j is %s', (q, pts, phase) => {
    expect(rotationRow(withTail('A', pts, q), 'D')!.phase).toBe(phase);
  });

  it('uses the momentum level for the direction of a single point', () => {
    expect(rotationRow(withTail('A', [[101, 101]], 'leading'), 'D')!.phase).toBe('Gaining momentum');
    expect(rotationRow(withTail('A', [[101, 99]], 'weakening'), 'D')!.phase).toBe('Deteriorating');
  });

  it('has no row for a sector with no tail in the timeframe', () => {
    expect(rotationRow(withTail('A', [[101, 101]], 'leading'), 'W')).toBeNull();
    expect(rotationRow(sector('B', { tooFew: true }), 'D')).toBeNull();
  });
});

describe('phases', () => {
  it('splits into strengthening and weakening ones', () => {
    for (const p of ['Rotating → Leading', 'Rotating → Improving', 'Gaining momentum', 'Recovering', 'Bottoming'] as const) expect(isPositivePhase(p)).toBe(true);
    for (const p of ['Rotating → Weakening', 'Rotating → Lagging', 'Fading', 'Deteriorating', 'Sinking', 'Stalling'] as const) expect(isPositivePhase(p)).toBe(false);
  });
});

describe('the table', () => {
  const rows = [
    withTail('Energy', [[103, 103], [104, 102.5], [104.5, 102]], 'leading'),
    withTail('Healthcare', [[103, 102], [104, 102.5], [105, 103]], 'leading'),
    withTail('Technology', [[97, 98], [96.5, 97.8], [96, 97.5]], 'lagging'),
  ].map(s => rotationRow(s, 'D')!) as RotationRow[];

  it('filters by name and by phase', () => {
    expect(filterRotation(rows, 'tech', null).map(r => r.sector)).toEqual(['Technology']);
    expect(filterRotation(rows, '', 'Fading').map(r => r.sector)).toEqual(['Energy']);
    expect(filterRotation(rows, '  ', null)).toHaveLength(3);
  });

  it('sorts by number, by quadrant strength and by name', () => {
    expect(sortRotation(rows, { key: 'vsMarket', dir: 'desc' }).map(r => r.sector)).toEqual(['Healthcare', 'Energy', 'Technology']);
    expect(sortRotation(rows, { key: 'momentum', dir: 'asc' }).map(r => r.sector)).toEqual(['Technology', 'Energy', 'Healthcare']);
    expect(sortRotation(rows, { key: 'quadrant', dir: 'desc' }).map(r => r.sector)).toEqual(['Energy', 'Healthcare', 'Technology']);
    expect(sortRotation(rows, { key: 'sector', dir: 'asc' }).map(r => r.sector)).toEqual(['Energy', 'Healthcare', 'Technology']);
  });
});
