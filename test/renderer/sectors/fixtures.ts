import type { Returns, SectorRow } from '../../../src/shared/sectors';

export const returns = (o: Partial<Returns> = {}): Returns => ({ d1: null, w1: null, m1: null, m3: null, m6: null, y1: null, ...o });

export const sector = (name: string, o: Partial<SectorRow> = {}): SectorRow => ({
  sector: name, members: [], returns: returns(), rrg: { D: [], W: [] }, quadrant: { D: null, W: null }, tooFew: false, ...o,
});
