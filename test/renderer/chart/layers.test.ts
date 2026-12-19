import { describe, expect, it } from 'vitest';
import type { IndicatorInstance } from '../../../src/renderer/chart/indicators';
import { indicatorLayerId, moveLayer, PAPER_ZONES_LAYER, resolveLayerOrder } from '../../../src/renderer/chart/layers';

const ind = (uid: string, id: string): IndicatorInstance => ({ uid, id, params: {}, hidden: false, styles: {} });

describe('chart background layer ordering', () => {
  it('places focused envelopes above trade zones and wide trend washes below by default', () => {
    const inds = [ind('ch1', 'autoChannel'), ind('vw1', 'vwapBands'), ind('ma1', 'sma')];
    expect(resolveLayerOrder([], inds)).toEqual([
      indicatorLayerId('vw1'),
      PAPER_ZONES_LAYER,
      indicatorLayerId('ch1'),
    ]);
  });

  it('preserves user reordering so Trade Zones can override VWAP Bands or vice versa', () => {
    const inds = [ind('ch1', 'autoChannel'), ind('vw1', 'vwapBands')];
    const initial = resolveLayerOrder([], inds);
    const movedUp = moveLayer(initial, PAPER_ZONES_LAYER, -1);
    expect(movedUp).toEqual([
      PAPER_ZONES_LAYER,
      indicatorLayerId('vw1'),
      indicatorLayerId('ch1'),
    ]);
    expect(resolveLayerOrder(movedUp, inds)).toEqual(movedUp);
  });
});
