// The stored choice of where chart loads take intraday bars from (Settings, "Intraday prices").
import { type IntradaySource, isIntradaySource } from '../../shared/intraday';
import type { Db } from '../db/open';
import { getSetting } from '../db/settings';
import { KEYS } from '../settings-keys';

/** The stored source; missing or not valid reads as Yahoo, which every install before the add-on is. */
export function readIntradaySource(db: Db): IntradaySource {
  const v = getSetting(db, KEYS.intradaySource);
  return isIntradaySource(v) ? v : 'yahoo';
}
