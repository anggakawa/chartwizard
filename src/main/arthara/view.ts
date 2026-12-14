// What Settings shows of Arthara: the key's mask, the collection settings, what a mode would cost and how much is stored.
import { ARTHARA_MODES, type ArtharaAccount, type ArtharaDataset, type ArtharaMode, type ArtharaView } from '../../shared/arthara';
import { allCoverage, CLASSIFICATION_STAMP, getStamp } from '../db/arthara';
import type { Db } from '../db/open';
import { maskToken, type SafeStorageLike } from '../secrets';
import { monthlyEstimate } from './plan';
import { lastArtharaAttempt } from './run';
import { isArtharaNoticeAccepted, loadArtharaKey, readArtharaSettings } from './settings';
import { artharaUniverse } from './universe';

/** How many stocks hold coverage of a dataset, the newest session covered, and how many are through the newer of that and `asOf`. */
function coverageCount(ax: Db, dataset: ArtharaDataset, asOf: number): { stocks: number; current: number; through: number | null } {
  const throughs = [...allCoverage(ax, dataset).values()].flatMap(c => (c.through === null ? [] : [c.through]));
  const through = throughs.length === 0 ? null : Math.max(...throughs);
  const newer = Math.max(through ?? 0, asOf);
  return { stocks: throughs.length, current: throughs.filter(t => t >= newer).length, through };
}

export function artharaView(d: { db: Db; ax: Db; safe: SafeStorageLike; account: ArtharaAccount | null }): ArtharaView {
  const { db, ax } = d;
  const key = loadArtharaKey(db, d.safe);
  const settings = readArtharaSettings(db);
  const { codes, liquid } = artharaUniverse(db, settings.liquidMin);
  const estimates = Object.fromEntries(ARTHARA_MODES.map(m => [m, monthlyEstimate(m, codes.length, liquid.size)])) as Record<ArtharaMode, number>;
  const attempt = lastArtharaAttempt(ax);
  const asOf = attempt?.asOf ?? 0;
  return {
    hasKey: key !== null,
    keyMask: maskToken(key),
    noticeAccepted: isArtharaNoticeAccepted(db),
    settings,
    universe: codes.length,
    liquid: liquid.size,
    estimates,
    brokers: { ...coverageCount(ax, 'brokers', asOf), historyLeft: attempt?.historyLeft ?? 0 },
    flow: coverageCount(ax, 'flow', asOf),
    account: d.account,
    lastAttempt: attempt,
    classificationAt: getStamp<number>(ax, CLASSIFICATION_STAMP),
  };
}
