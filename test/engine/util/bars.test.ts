import { expect, it } from 'vitest';
import { assertAscending } from '../../../src/engine/util/bars';
import type { Bar } from '../../../src/shared/types';

const bar = (t: number): Bar => ({ t, o: 1, h: 2, l: 1, c: 2, v: 1 });
const message = 'bars must be in strictly ascending t order';

it('accepts empty, single and strictly ascending bars', () => {
  expect(() => assertAscending([])).not.toThrow();
  expect(() => assertAscending([bar(20260105)])).not.toThrow();
  expect(() => assertAscending([bar(20260105), bar(20260106), bar(20260202)])).not.toThrow();
});
it('rejects a duplicate or out-of-order t with the contract message', () => {
  expect(() => assertAscending([bar(20260105), bar(20260105)])).toThrow(new Error(message));
  expect(() => assertAscending([bar(20260106), bar(20260105)])).toThrow(new Error(message));
  expect(() => assertAscending([bar(20260105), bar(20260107), bar(20260106)])).toThrow(new Error(message));
});
