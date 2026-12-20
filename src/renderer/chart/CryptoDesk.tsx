// Crypto's order book and tape desk: the Book tab for a `.CC` code, reading the exchange's live stream through
// `useLiveOrderbook` / `useLiveTicks` (Binance or OKX) and explaining when there is no book yet.
import {
  NEEDS_CRYPTO_LIVE,
  VENUE_NAME,
  coinOf,
  isCryptoVenue,
  type CryptoVenue,
} from '../../shared/crypto-live';
import type { LiveOrderbook, LiveTick } from '../../shared/live-feed';
import { bareCode } from '../../shared/markets';
import { fmtMoney } from '../format';
import { useCryptoLive, useLiveOrderbook, useLiveTicks } from '../live-feed';
import { bookDecimals, fmtBookPrice, fmtCoins, tapeTotals } from './crypto-desk-format';

export type CryptoDeskProps = {
  code: string;
  /** Crypto comes from Binance + OKX now. */
  live: boolean;
  onPickPrice(price: number, side: 'bid' | 'offer'): void;
  onOpenSettings(): void;
};

export type CryptoDeskViewProps = CryptoDeskProps & {
  book: LiveOrderbook | null;
  ticks: readonly LiveTick[];
  /** Which exchange serves each coin, and what is wrong with the others, by bare code: what `useCryptoLive()` gives. */
  venues: Readonly<Record<string, CryptoVenue>>;
  problems: Readonly<Record<string, string>>;
};

const MAX_BOOK_ROWS = 10;
/** Both exchanges stream the top 20 (Binance) or 5 (OKX) levels; more in a frame is not read. */
const MAX_BOOK_LEVELS = 20;
const MAX_TAPE_ROWS = 40;
const WIB_OFFSET_MS = 7 * 3600_000;
const MAX_TIME_MS = 8.64e15;
const COUNT_FMT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

function fmtClock(ms: number): string {
  const d = new Date(ms + WIB_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return '–';
  const p = (v: number) => String(v).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

const fmtOrders = (n: number): string => (n > 0 ? COUNT_FMT.format(Math.round(n)) : '–');

type Level = { price: number; lot: number; freq: number };

/** The usable levels of one side, best price first, capped at what an exchange streams. */
function cleanLevels(levels: LiveOrderbook['bids'] | undefined, bids: boolean): Level[] {
  if (!Array.isArray(levels)) return [];
  const out: Level[] = [];
  for (const level of levels) {
    if (out.length >= MAX_BOOK_LEVELS) break;
    if (!level || typeof level !== 'object') continue;
    if (!positive(level.price) || !positive(level.lot)) continue;
    out.push({ price: level.price, lot: level.lot, freq: positive(level.freq) ? level.freq : 0 });
  }
  out.sort((a, b) => (bids ? b.price - a.price : a.price - b.price));
  return out;
}

/** The newest usable trades on the tape; the side must be known to be shown and counted. */
function cleanTicks(ticks: readonly LiveTick[]): LiveTick[] {
  if (!Array.isArray(ticks)) return [];
  const start = Math.max(0, ticks.length - MAX_TAPE_ROWS);
  const out: LiveTick[] = [];
  for (let i = start; i < ticks.length; i++) {
    const t = ticks[i];
    if (!t || typeof t !== 'object') continue;
    if (t.side !== 'BUY' && t.side !== 'SELL') continue;
    if (!positive(t.price) || !positive(t.lot) || !positive(t.value)) continue;
    if (!positive(t.ts) || t.ts > MAX_TIME_MS) continue;
    out.push(t);
  }
  return out;
}

export function CryptoDeskView({
  code,
  live,
  book,
  ticks,
  venues,
  problems,
  onPickPrice,
  onOpenSettings,
}: CryptoDeskViewProps) {
  const pair = bareCode(code).toUpperCase();
  const coin = coinOf(code);
  const problem = problems[pair] || null;
  const venueInState = venues[pair] ?? null;

  if (!live) {
    return (
      <div className="ob-empty" data-testid="crypto-desk">
        <p className="ob-empty-title">Crypto order books need Binance + OKX</p>
        <p className="ob-empty-desc">{NEEDS_CRYPTO_LIVE}</p>
        <div className="ob-empty-actions">
          <button type="button" className="btn btn-primary" onClick={onOpenSettings}>Settings</button>
        </div>
      </div>
    );
  }

  if (!book) {
    if (problem !== null) {
      return (
        <div className="ob-empty" data-testid="crypto-desk">
          <p className="ob-empty-title">No live order book for {pair}</p>
          <p className="ob-empty-desc">{problem}</p>
        </div>
      );
    }
    const title = venueInState === 'binance' ? 'Connecting to Binance…'
      : venueInState === 'okx' ? 'Connecting to OKX…'
        : 'Finding the exchange…';
    return (
      <div className="ob-empty" data-testid="crypto-desk">
        <p className="ob-empty-title">{title}</p>
        <p className="ob-empty-desc">Live order book and trades for {pair} appear here as they stream.</p>
      </div>
    );
  }

  const bids = cleanLevels(book.bids, true);
  const offers = cleanLevels(book.offers, false);
  const shownBids = bids.slice(0, MAX_BOOK_ROWS);
  const shownOffers = offers.slice(0, MAX_BOOK_ROWS);
  const rows = Math.max(shownBids.length, shownOffers.length);
  const decimals = bookDecimals([...bids.map(l => l.price), ...offers.map(l => l.price)]);
  const showOrders = bids.some(l => l.freq > 0) || offers.some(l => l.freq > 0);

  let bidTotal = 0;
  let offerTotal = 0;
  for (const l of bids) bidTotal += l.lot;
  for (const l of offers) offerTotal += l.lot;
  const allLots = bidTotal + offerTotal;
  const bidSharePct = Number.isFinite(allLots) && allLots > 0
    ? Math.max(0, Math.min(100, Math.round((bidTotal / allLots) * 100)))
    : 50;

  let maxLot = 0;
  for (const l of shownBids) if (l.lot > maxLot) maxLot = l.lot;
  for (const l of shownOffers) if (l.lot > maxLot) maxLot = l.lot;

  const bestBid = bids.length > 0 ? bids[0].price : null;
  const bestOffer = offers.length > 0 ? offers[0].price : null;
  const spread = bestBid !== null && bestOffer !== null && bestOffer >= bestBid ? bestOffer - bestBid : null;
  const mid = bestBid !== null && bestOffer !== null ? (bestBid + bestOffer) / 2 : null;
  const spreadBps = spread !== null && mid !== null && mid > 0 ? (spread / mid) * 10_000 : null;

  const tapeTicks = cleanTicks(ticks);
  const totals = tapeTotals(tapeTicks);
  const recentTicks = [...tapeTicks].reverse();
  const tapeDecimals = Math.max(decimals, bookDecimals(tapeTicks.map(t => t.price)));

  const venue: CryptoVenue | null = isCryptoVenue(book.source) ? book.source : venueInState;
  const venueName = venue !== null ? VENUE_NAME[venue] : null;

  return (
    <div className="ob-content ob-crypto-desk" data-testid="crypto-desk">
      <div className="ob-pressure">
        <div className="ob-pressure-row">
          <span className="up">Bids {bidSharePct}%</span>
          <span className="muted">Offers {100 - bidSharePct}%</span>
        </div>
        <div className="ob-scalebar" role="img" aria-label={`Bid share ${bidSharePct}%`}>
          <div className="ob-scalebar-bid" style={{ width: `${bidSharePct}%` }} />
        </div>
      </div>

      <div className="ob-table-scroll">
        <table className="ob-table ob-crypto-table" data-testid="crypto-desk-book">
          <thead>
            <tr>
              {showOrders && <th className="num">Orders</th>}
              <th className="num">Bid Amount ({coin})</th>
              <th className="num ob-px-col">Bid</th>
              <th className="num ob-px-col">Offer</th>
              <th className="num">Offer Amount ({coin})</th>
              {showOrders && <th className="num">Orders</th>}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => {
              const b = shownBids[i];
              const o = shownOffers[i];
              const bPct = b && maxLot > 0 ? Math.min(100, (b.lot / maxLot) * 100) : 0;
              const oPct = o && maxLot > 0 ? Math.min(100, (o.lot / maxLot) * 100) : 0;
              return (
                <tr key={i}>
                  {showOrders && <td className="num muted">{b ? fmtOrders(b.freq) : ''}</td>}
                  <td className="num ob-amt-cell">
                    {b && <span className="ob-bar ob-bar-bid" style={{ width: `${bPct.toFixed(1)}%` }} />}
                    <span className="ob-cell-txt">{b ? fmtCoins(b.lot) : ''}</span>
                  </td>
                  <td className="num ob-px">
                    {b && (
                      <button
                        type="button"
                        className="ob-px-btn"
                        onClick={() => onPickPrice(b.price, 'bid')}
                        title={`Buy at ${fmtBookPrice(b.price, decimals)}`}
                        aria-label={`Choose bid price ${fmtBookPrice(b.price, decimals)}`}
                      >
                        {fmtBookPrice(b.price, decimals)}
                      </button>
                    )}
                  </td>
                  <td className="num ob-px">
                    {o && (
                      <button
                        type="button"
                        className="ob-px-btn"
                        onClick={() => onPickPrice(o.price, 'offer')}
                        title={`Buy at ${fmtBookPrice(o.price, decimals)}`}
                        aria-label={`Choose offer price ${fmtBookPrice(o.price, decimals)}`}
                      >
                        {fmtBookPrice(o.price, decimals)}
                      </button>
                    )}
                  </td>
                  <td className="num ob-amt-cell">
                    {o && <span className="ob-bar ob-bar-off" style={{ width: `${oPct.toFixed(1)}%` }} />}
                    <span className="ob-cell-txt">{o ? fmtCoins(o.lot) : ''}</span>
                  </td>
                  {showOrders && <td className="num muted">{o ? fmtOrders(o.freq) : ''}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="ob-spread" data-testid="crypto-desk-spread">
        {spread !== null ? (
          <>
            Spread <b>${fmtBookPrice(spread, decimals)}</b>
            {spreadBps !== null && <span className="muted"> ({spreadBps.toFixed(2)} bps)</span>}
          </>
        ) : (
          <span className="muted">Spread –</span>
        )}
      </div>

      <section className="ob-tape" data-testid="crypto-desk-tape" aria-label={`Live trades for ${pair}`}>
        <div className="ob-tape-head">
          <span className="ob-tape-title">Live trades · {pair}</span>
          {totals.buyPct !== null && (
            <span className={`ob-tape-net ${totals.buyPct >= 50 ? 'up' : 'down'}`}>
              Buy share {totals.buyPct}%
            </span>
          )}
        </div>
        {totals.buyPct !== null && (
          <div className="ob-scalebar ob-tape-bar" role="img" aria-label={`Buy share ${totals.buyPct}%`}>
            <div className="ob-scalebar-bid" style={{ width: `${totals.buyPct}%` }} />
          </div>
        )}
        {recentTicks.length === 0 ? (
          <p className="ob-tape-empty">No live trades yet.</p>
        ) : (
          <div className="ob-tape-scroll">
            <table className="ob-tape-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Side</th>
                  <th className="num">Price</th>
                  <th className="num">Amount ({coin})</th>
                  <th className="num">Value</th>
                </tr>
              </thead>
              <tbody>
                {recentTicks.map((t, i) => {
                  const isBuy = t.side === 'BUY';
                  return (
                    <tr key={`${t.ts}-${i}`}>
                      <td className="muted">{fmtClock(t.ts)}</td>
                      <td>
                        <span className={`ob-side-tag ${isBuy ? 'buy' : 'sell'}`}>{isBuy ? 'Buy' : 'Sell'}</span>
                      </td>
                      <td className={`num ${isBuy ? 'up' : 'down'}`}>{fmtBookPrice(t.price, tapeDecimals)}</td>
                      <td className="num">{fmtCoins(t.lot)}</td>
                      <td className="num muted">{fmtMoney(t.value, 'CC')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {venueName !== null && (
        <div className="ob-credit-line">
          <span data-testid="crypto-desk-credit">Live from {venueName}</span>
          {venue === 'okx' && <span className="ob-credit-note">Shows the best 5 levels only</span>}
        </div>
      )}
    </div>
  );
}

export function CryptoDesk(props: CryptoDeskProps) {
  const book = useLiveOrderbook(props.code);
  const ticks = useLiveTicks(props.code);
  const crypto = useCryptoLive();
  return (
    <CryptoDeskView
      {...props}
      book={book}
      ticks={ticks}
      venues={crypto.venues}
      problems={crypto.problems}
    />
  );
}
