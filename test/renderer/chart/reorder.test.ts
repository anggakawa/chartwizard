import { describe, expect, it } from 'vitest';
import { dropSlot, moveAmongShown, moveInstance, paneMoves, slotToIndex } from '../../../src/renderer/chart/reorder';

const list = ['a', 'b', 'c', 'd'].map(uid => ({ uid }));
const uids = (l: readonly { uid: string }[]) => l.map(i => i.uid).join('');

describe('moveInstance', () => {
  it('moves up, down and to either end', () => {
    expect(uids(moveInstance(list, 'c', 0))).toBe('cabd');
    expect(uids(moveInstance(list, 'a', 2))).toBe('bcad');
    expect(uids(moveInstance(list, 'b', 3))).toBe('acdb');
  });
  it('moveInstance no-op on own slot', () => {
    expect(moveInstance(list, 'b', 1)).toBe(list);
  });
  it('unknown uid is a no-op', () => {
    expect(moveInstance(list, 'z', 0)).toBe(list);
  });
  it('clamps a target past the ends', () => {
    expect(uids(moveInstance(list, 'a', 9))).toBe('bcda');
    expect(uids(moveInstance(list, 'd', -2))).toBe('dabc');
  });
});

it('dropSlot counts the row midpoints above the pointer', () => {
  expect(dropSlot([10, 30, 50], 5)).toBe(0);
  expect(dropSlot([10, 30, 50], 31)).toBe(2);
  expect(dropSlot([10, 30, 50], 99)).toBe(3);
});

it('slotToIndex accounts for the dragged row leaving its place', () => {
  expect(slotToIndex(1, 3)).toBe(2);
  expect(slotToIndex(2, 0)).toBe(0);
  expect(slotToIndex(1, 1)).toBe(1);
  expect(slotToIndex(1, 2)).toBe(1);
});

describe('paneMoves', () => {
  it('swaps two panes with one move', () => {
    expect(paneMoves(['a', 'b'], ['b', 'a'])).toEqual([{ uid: 'b', to: 0 }]);
  });
  it('brings the last pane to the top with one move', () => {
    expect(paneMoves(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([{ uid: 'c', to: 0 }]);
  });
  it('needs no moves when the order already matches', () => {
    expect(paneMoves(['a', 'b'], ['a', 'b'])).toEqual([]);
  });
  it('reaches the wanted order for a reversal', () => {
    const moves = paneMoves(['a', 'b', 'c'], ['c', 'b', 'a']);
    const sim = ['a', 'b', 'c'];
    for (const m of moves) sim.splice(m.to, 0, ...sim.splice(sim.indexOf(m.uid), 1));
    expect(sim).toEqual(['c', 'b', 'a']);
  });
});

it('moveAmongShown lands on the row the user sees, past saved indicators that are not on the chart', () => {
  const shown = list.filter(i => i.uid !== 'b');          // a c d: b's add-on is not loaded
  expect(uids(moveAmongShown(list, shown, 'a', 1))).toBe('bcad');
  expect(uids(moveAmongShown(list, shown, 'd', 0))).toBe('dabc');
  expect(uids(moveAmongShown(list, shown, 'a', 9))).toBe('bcda');
  expect(moveAmongShown(list, shown, 'c', 1)).toBe(list);
  expect(moveAmongShown(list, [], 'c', 1)).toBe(list);
});
