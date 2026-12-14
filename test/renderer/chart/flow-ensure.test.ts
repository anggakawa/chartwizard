import { expect, it } from 'vitest';
import { FLOW_ENSURE_DEBOUNCE_MS, flowCodes } from '../../../src/renderer/chart/flow-ensure';

it('waits 400 ms after the code list last changed, as the Brokers panel does', () => expect(FLOW_ENSURE_DEBOUNCE_MS).toBe(400));

it('lists the codes to ensure', () => {
  expect(flowCodes([{ code: 'BBCA', tf: 'D' }, { code: 'AAPL.US', tf: 'D' }, { code: 'JKSE.INDX', tf: 'D' }, { code: 'TLKM', tf: '5m' }, { code: 'BBCA', tf: 'W' }], [{ id: 'netForeign' }])).toEqual(['BBCA']);
  expect(flowCodes([{ code: 'BBCA', tf: 'D' }], [{ id: 'netForeign', hidden: true }])).toEqual([]);
  expect(flowCodes([{ code: 'BBCA', tf: 'D' }], [{ id: 'rsi' }])).toEqual([]);
});
it('keeps pane order without duplicates, and one visible Net Foreign is enough', () => {
  const panes = [{ code: 'TLKM', tf: 'W' }, { code: 'BBCA', tf: 'D' }, { code: 'TLKM', tf: 'D' }] as const;
  expect(flowCodes(panes, [{ id: 'netForeign', hidden: true }, { id: 'netForeign' }])).toEqual(['TLKM', 'BBCA']);
});
