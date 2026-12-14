import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import type { BrokerRow, FlowExactRow } from '../../../src/main/arthara/client';
import {
  ARTHARA_MIGRATIONS, allCoverage, brokerNameMap, brokerRange, brokerRowsPerSession, flowExactRange, getCoverage, getStamp, hasCoverage,
  listBrokerMetrics, listClassification, openArtharaDb, openArtharaReadonly, replaceBrokerNames, replaceClassification, setAtFloor, setBrokerMetrics,
  setSkip, setStamp, storeBrokerPage, storeBrokerRows, storeFlowPage, storeFlowRows, type ClassificationRow,
} from '../../../src/main/db/arthara';
import { isSectorLevel } from '../../../src/shared/sectors';
import type { Db } from '../../../src/main/db/open';

const open: Db[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const d of open.splice(0)) if (d.open) d.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function mem(): Db {
  const ax = openArtharaDb(':memory:');
  open.push(ax);
  return ax;
}
const row = (code: string, date: number, broker: string, desk: 0 | 1): BrokerRow =>
  ({ code, date, broker, desk, buyVol: 1000, buyVal: 500000, sellVol: 400, sellVal: 200000 });

const f = (code: string, date: number, buyVal: number, sellVal: number): FlowExactRow => ({ code, date, buyVal, sellVal });

it('creates the six tables', () => {
  const ax = mem();
  const names = (ax.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name);
  expect(names).toEqual(expect.arrayContaining(['coverage', 'broker_rows', 'broker_metrics', 'brokers', 'stamps', 'flow_exact']));
  expect(ax.pragma('user_version', { simple: true })).toBe(ARTHARA_MIGRATIONS.length);
});

it('hasCoverage is true once a stock of the dataset has a through, and a skip alone or another dataset does not count', () => {
  const ax = mem();
  expect(hasCoverage(ax, 'flow')).toBe(false);
  setSkip(ax, 'flow', 'BBCA', 20261216);
  storeBrokerPage(ax, [], [{ code: 'TLKM', first: 20261102, through: 20261106 }]);
  expect(hasCoverage(ax, 'flow')).toBe(false);
  expect(hasCoverage(ax, 'brokers')).toBe(true);
  storeFlowPage(ax, [], [{ code: 'TLKM', first: 20261102, through: 20261106 }]);
  expect(hasCoverage(ax, 'flow')).toBe(true);
});

it('reopens a file without migrating again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arthara-'));
  dirs.push(dir);
  const file = join(dir, 'sub', 'arthara.sqlite');
  const a = openArtharaDb(file);
  storeBrokerRows(a, [row('BBCA', 20261113, 'AK', 0)]);
  a.close();
  const b = openArtharaDb(file);
  open.push(b);
  expect(brokerRange(b, 'BBCA', 20261113, 20261113)).toHaveLength(1);
  expect(b.pragma('user_version', { simple: true })).toBe(ARTHARA_MIGRATIONS.length);
});

it('stores a page and its coverage together', () => {
  const ax = mem();
  storeBrokerPage(ax, [row('BBCA', 20261113, 'AK', 0)], [{ code: 'BBCA', first: 20261016, through: 20261113 }, { code: 'MAPI', first: 20261016, through: 20261113 }]);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toEqual({ first: 20261016, through: 20261113, atFloor: false, skipUntil: null });
  expect(getCoverage(ax, 'brokers', 'MAPI')?.through).toBe(20261113);
  expect(brokerRange(ax, 'BBCA', 20261113, 20261113)).toHaveLength(1);
  expect(allCoverage(ax, 'brokers').size).toBe(2);
  expect(allCoverage(ax, 'flow').size).toBe(0);
});

it('widens coverage and never narrows it', () => {
  const ax = mem();
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20261016, through: 20261113 }]);
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20261114, through: 20261116 }]);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: 20261016, through: 20261116 });
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20260901, through: 20261015 }]);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: 20260901, through: 20261116 });
});

it('widens the coverage of a code that only held a skip', () => {
  const ax = mem();
  setSkip(ax, 'brokers', 'BBCA', 20261216);
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20261016, through: 20261113 }]);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toEqual({ first: 20261016, through: 20261113, atFloor: false, skipUntil: 20261216 });
});

it('setAtFloor marks the floor and leaves first, through and the skip alone', () => {
  const ax = mem();
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20261016, through: 20261113 }]);
  setSkip(ax, 'brokers', 'BBCA', 20261216);
  setAtFloor(ax, 'brokers', 'BBCA');
  expect(getCoverage(ax, 'brokers', 'BBCA')).toEqual({ first: 20261016, through: 20261113, atFloor: true, skipUntil: 20261216 });
  setAtFloor(ax, 'flow', 'BBCA');
  expect(allCoverage(ax, 'flow').size).toBe(0);
});

it('sets atFloor for the covered codes only when asked', () => {
  const ax = mem();
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20230101, through: 20261113 }], true);
  expect(getCoverage(ax, 'brokers', 'BBCA')?.atFloor).toBe(true);
  storeBrokerPage(ax, [], [{ code: 'BBCA', first: 20230101, through: 20261116 }]);
  expect(getCoverage(ax, 'brokers', 'BBCA')?.atFloor).toBe(true);
});

it('writes nothing when a row is bad', () => {
  const ax = mem();
  storeBrokerPage(ax, [row('BBCA', 20261113, 'AK', 0)], [{ code: 'BBCA', first: 20261113, through: 20261113 }]);
  const bad = { ...row('BBCA', 20261114, 'AK', 0), buyVol: NaN };
  expect(() => storeBrokerPage(ax, [row('BBCA', 20261112, 'ZP', 0), bad], [{ code: 'BBCA', first: 20261112, through: 20261114 }])).toThrow();
  expect(brokerRange(ax, 'BBCA', 0, 99999999)).toHaveLength(1);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toMatchObject({ first: 20261113, through: 20261113 });
  expect(() => storeBrokerRows(ax, [{ ...row('BBCA', 20261115, 'AK', 0), sellVal: Infinity }])).toThrow();
  expect(brokerRange(ax, 'BBCA', 0, 99999999)).toHaveLength(1);
});

it('stores the same row twice as one', () => {
  const ax = mem();
  const r = row('BBCA', 20261113, 'AK', 0);
  storeBrokerPage(ax, [r, { ...r, buyVal: 5 }], [{ code: 'BBCA', first: 20261113, through: 20261113 }]);
  expect(brokerRange(ax, 'BBCA', 20261113, 20261113)).toEqual([expect.objectContaining({ buyVal: 5 })]);
});

it('keeps the two desks of a broker apart', () => {
  const ax = mem();
  storeBrokerRows(ax, [row('BBCA', 20261113, 'AK', 0), row('BBCA', 20261113, 'AK', 1)]);
  expect(brokerRange(ax, 'BBCA', 20261113, 20261113).map((r) => r.desk)).toEqual([0, 1]);
});

it('reads a range by date, broker and desk, without the code', () => {
  const ax = mem();
  storeBrokerRows(ax, [row('BBCA', 20261114, 'AK', 0), row('BBCA', 20261113, 'ZP', 0), row('BBCA', 20261113, 'AK', 1),
    row('BBCA', 20261113, 'AK', 0), row('BBCA', 20261110, 'AK', 0), row('BBRI', 20261113, 'AK', 0)]);
  const got = brokerRange(ax, 'BBCA', 20261111, 20261114);
  expect(got.map((r) => [r.date, r.broker, r.desk])).toEqual([[20261113, 'AK', 0], [20261113, 'AK', 1], [20261113, 'ZP', 0], [20261114, 'AK', 0]]);
  expect(got[0]).toEqual({ date: 20261113, broker: 'AK', desk: 0, buyVol: 1000, buyVal: 500000, sellVol: 400, sellVal: 200000 });
});

it('storeBrokerRows leaves coverage alone', () => {
  const ax = mem();
  storeBrokerRows(ax, [row('BBCA', 20261113, 'AK', 0)]);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toBeNull();
  expect(brokerRange(ax, 'BBCA', 20261113, 20261113)).toHaveLength(1);
});

it('records a skip on a code without coverage', () => {
  const ax = mem();
  setSkip(ax, 'brokers', 'BBCA', 20261216);
  expect(getCoverage(ax, 'brokers', 'BBCA')).toEqual({ first: null, through: null, atFloor: false, skipUntil: 20261216 });
});

it('counts rows a session', () => {
  const ax = mem();
  storeBrokerRows(ax, [
    row('BBCA', 20261113, 'AK', 0), row('BBCA', 20261113, 'AK', 1), row('BBCA', 20261113, 'ZP', 0),
    ...['A', 'B', 'C', 'D', 'E'].map((b) => row('BBCA', 20261116, b, 0)),
  ]);
  expect(brokerRowsPerSession(ax, 'BBCA')).toBe(4);
  expect(brokerRowsPerSession(ax, 'NOPE')).toBeNull();
});

it('names a broker by its short name, else its name', () => {
  const ax = mem();
  replaceBrokerNames(ax, [
    { code: 'AK', name: 'UBS Sekuritas Indonesia', shortName: 'UBS', active: true },
    { code: 'ZZ', name: 'Zed Sekuritas Indonesia', shortName: null, active: false },
  ]);
  expect(Object.fromEntries(brokerNameMap(ax))).toEqual({ AK: 'UBS', ZZ: 'Zed Sekuritas Indonesia' });
  replaceBrokerNames(ax, [{ code: 'AK', name: 'UBS', shortName: 'UBS', active: true }]);
  expect([...brokerNameMap(ax).keys()]).toEqual(['AK']);
});

it('keeps one metrics row a stock', () => {
  const ax = mem();
  setBrokerMetrics(ax, 'BBCA', { date: 20261113, accum5: 1, accum20: 2, fdesk5: 3, fdesk20: 4 });
  setBrokerMetrics(ax, 'BBCA', { date: 20261116, accum5: 5, accum20: null, fdesk5: 7, fdesk20: 8 });
  const all = listBrokerMetrics(ax);
  expect(all.size).toBe(1);
  expect(all.get('BBCA')).toEqual({ date: 20261116, accum5: 5, accum20: null, fdesk5: 7, fdesk20: 8 });
});

it('reads a stamp back as JSON, null when absent', () => {
  const ax = mem();
  expect(getStamp(ax, 'lastAttempt')).toBeNull();
  setStamp(ax, 'lastAttempt', { at: 1, outcome: 'ok' });
  expect(getStamp(ax, 'lastAttempt')).toEqual({ at: 1, outcome: 'ok' });
  setStamp(ax, 'lastAttempt', 7);
  expect(getStamp<number>(ax, 'lastAttempt')).toBe(7);
});

it('upgrades a version 1 file: the new table is there and the stored rows stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arthara-'));
  dirs.push(dir);
  const file = join(dir, 'arthara.sqlite');
  const old = new Database(file);
  old.exec(ARTHARA_MIGRATIONS[0]);
  old.pragma('user_version = 1');
  old.prepare('INSERT INTO broker_rows (code, date, broker, desk, buy_vol, buy_val, sell_vol, sell_val) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'BBCA', 20261113, 'AK', 0, 1, 2, 3, 4,
  );
  old.close();
  const ax = openArtharaDb(file);
  open.push(ax);
  expect(ax.pragma('user_version', { simple: true })).toBe(ARTHARA_MIGRATIONS.length);
  expect(ax.prepare(`SELECT name FROM sqlite_master WHERE name = 'flow_exact'`).all()).toHaveLength(1);
  expect(brokerRange(ax, 'BBCA', 20261113, 20261113)).toHaveLength(1);
});

it('stores exact flow above zero with its coverage', () => {
  const ax = mem();
  storeFlowPage(ax, [f('BBCA', 20261028, 5, 3), f('MAPI', 20261028, 0, 0)], [
    { code: 'BBCA', first: 20231117, through: 20261029 }, { code: 'MAPI', first: 20231117, through: 20261029 },
  ]);
  expect(flowExactRange(ax, 'BBCA', 20231117)).toEqual([{ date: 20261028, buyVal: 5, sellVal: 3 }]);
  expect(flowExactRange(ax, 'MAPI', 20231117)).toEqual([]);
  expect(getCoverage(ax, 'flow', 'MAPI')).toMatchObject({ first: 20231117, through: 20261029 });
  expect(getCoverage(ax, 'brokers', 'BBCA')).toBeNull();
});

it('keeps a row with only a sell', () => {
  const ax = mem();
  storeFlowRows(ax, [f('BBCA', 20261028, 0, 7)]);
  expect(flowExactRange(ax, 'BBCA', 0)).toEqual([{ date: 20261028, buyVal: 0, sellVal: 7 }]);
  expect(getCoverage(ax, 'flow', 'BBCA')).toBeNull();
});

it('widens flow coverage the way broker coverage widens, and sets atFloor when asked', () => {
  const ax = mem();
  storeFlowPage(ax, [], [{ code: 'BBCA', first: 20261016, through: 20261113 }]);
  storeFlowPage(ax, [], [{ code: 'BBCA', first: 20260901, through: 20261015 }], true);
  expect(getCoverage(ax, 'flow', 'BBCA')).toEqual({ first: 20260901, through: 20261113, atFloor: true, skipUntil: null });
});

it('writes nothing when a flow row is bad', () => {
  const ax = mem();
  storeFlowPage(ax, [f('BBCA', 20261113, 1, 1)], [{ code: 'BBCA', first: 20261113, through: 20261113 }]);
  expect(() => storeFlowPage(ax, [f('BBCA', 20261112, 4, 4), f('BBCA', 20261114, NaN, 2)], [{ code: 'BBCA', first: 20261112, through: 20261114 }])).toThrow();
  expect(flowExactRange(ax, 'BBCA', 0)).toHaveLength(1);
  expect(getCoverage(ax, 'flow', 'BBCA')).toMatchObject({ first: 20261113, through: 20261113 });
  expect(() => storeFlowRows(ax, [f('BBCA', 20261115, 1, Infinity)])).toThrow();
  expect(flowExactRange(ax, 'BBCA', 0)).toHaveLength(1);
});

it('stores the same flow row twice as one', () => {
  const ax = mem();
  storeFlowPage(ax, [f('BBCA', 20261113, 1, 1), f('BBCA', 20261113, 9, 2)], [{ code: 'BBCA', first: 20261113, through: 20261113 }]);
  expect(flowExactRange(ax, 'BBCA', 0)).toEqual([{ date: 20261113, buyVal: 9, sellVal: 2 }]);
});

it('reads flow from a date on, oldest first', () => {
  const ax = mem();
  storeFlowRows(ax, [f('BBCA', 20261114, 1, 1), f('BBCA', 20261110, 2, 2), f('BBCA', 20261113, 3, 3), f('BBRI', 20261113, 4, 4)]);
  expect(flowExactRange(ax, 'BBCA', 20261111)).toEqual([{ date: 20261113, buyVal: 3, sellVal: 3 }, { date: 20261114, buyVal: 1, sellVal: 1 }]);
});

it('opens a current file read-only and gives null for a missing, foreign or old one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arthara-'));
  dirs.push(dir);
  const current = join(dir, 'arthara.sqlite');
  const main = openArtharaDb(current);
  open.push(main);
  storeFlowRows(main, [f('BBCA', 20261113, 5, 3)]);
  const ro = openArtharaReadonly(current);
  expect(ro).not.toBeNull();
  open.push(ro!);
  expect(flowExactRange(ro!, 'BBCA', 0)).toEqual([{ date: 20261113, buyVal: 5, sellVal: 3 }]);
  expect(() => ro!.prepare('INSERT INTO stamps (key, value) VALUES (?, ?)').run('k', '1')).toThrow();

  const text = join(dir, 'notes.txt');
  writeFileSync(text, 'not a database, only some words in a file');
  const old = join(dir, 'old.sqlite');
  const v1 = new Database(old);
  v1.exec(ARTHARA_MIGRATIONS[0]);
  v1.pragma('user_version = 1');
  v1.close();
  expect(openArtharaReadonly(join(dir, 'missing.sqlite'))).toBeNull();
  expect(existsSync(join(dir, 'missing.sqlite'))).toBe(false);               // never created
  expect(openArtharaReadonly(text)).toBeNull();
  expect(openArtharaReadonly(old)).toBeNull();
  const check = new Database(old, { readonly: true });
  expect(check.pragma('user_version', { simple: true })).toBe(1);                // never migrated
  check.close();
  expect(openArtharaReadonly(undefined)).toBeNull();
});

it('opens read-only a file a newer build migrated past this one, as main does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arthara-'));
  dirs.push(dir);
  const newer = join(dir, 'arthara.sqlite');
  const main = openArtharaDb(newer);
  storeFlowRows(main, [f('BBCA', 20261113, 5, 3)]);
  main.exec('CREATE TABLE later_table (x INTEGER)');
  main.pragma(`user_version = ${ARTHARA_MIGRATIONS.length + 1}`);
  main.close();
  open.push(openArtharaDb(newer));                                                // main opens it unchanged
  const ro = openArtharaReadonly(newer);
  expect(ro).not.toBeNull();
  open.push(ro!);
  expect(flowExactRange(ro!, 'BBCA', 0)).toEqual([{ date: 20261113, buyVal: 5, sellVal: 3 }]);
});

const cls = (code: string, sector: string, industry: string): ClassificationRow => ({
  code, status: 'active', sectorCode: sector[0], sector, sectorId: null, subsectorCode: `${sector[0]}1`, subsector: `${sector} sub`, subsectorId: null,
  industryCode: `${sector[0]}11`, industry, industryId: null, subIndustryCode: `${sector[0]}111`, subIndustry: industry, subIndustryId: null,
});

it('a fresh file is at the classification schema', () => {
  const ax = mem();
  expect(ax.pragma('user_version', { simple: true })).toBe(ARTHARA_MIGRATIONS.length);
  expect(ax.prepare('SELECT * FROM classification').all()).toEqual([]);
});

it('replaceClassification swaps the whole table', () => {
  const ax = mem();
  replaceClassification(ax, [cls('AADI', 'Energy', 'Coal'), cls('BBCA', 'Financials', 'Banks')]);
  expect(listClassification(ax).map((r) => r.code)).toEqual(['AADI', 'BBCA']);
  replaceClassification(ax, [cls('BBCA', 'Financials', 'Banks')]);
  expect(listClassification(ax)).toEqual([cls('BBCA', 'Financials', 'Banks')]);
});

it('isSectorLevel accepts the three levels only', () => {
  for (const v of ['sector', 'subsector', 'industry']) expect(isSectorLevel(v)).toBe(true);
  for (const v of ['sub_industry', '', null]) expect(isSectorLevel(v)).toBe(false);
});
