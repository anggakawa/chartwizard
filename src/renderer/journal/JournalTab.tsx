// The Journal tab: paper-book reviews, P&L KPIs, equity curve, calendar heatmap, behaviour breakdowns,
// a filterable trades table and a trade detail drawer with persistent review metadata. Reads only real
// paper books from journal.sqlite through the journal IPC methods; never mixes currencies or shows demo data.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { bareCode } from '../../shared/markets';
import { fmtPaperMoney, fmtPaperQty, fmtPaperQtyLong, fmtPillPnl, fmtSignedPct } from '../../shared/paper-sizing';
import {
  JOURNAL_EMOTIONS, JOURNAL_MISTAKES, JOURNAL_PROCESS_GRADES, JOURNAL_REVIEW_STATUSES, JOURNAL_TIMEFRAMES,
  type JournalBookAnalytics, type JournalBookDetail, type JournalBookSummary, type JournalBreakdownRow,
  type JournalCalendarDay, type JournalProcessGrade, type JournalReviewStatus, type JournalTimeframe,
  type JournalTradeRow, type TradeMetadata, type TradeMetadataPatch,
} from '../../shared/trading/journal-types';
import type { Currency } from '../../shared/trading/types';
import { buildTradeReviewSuggestions } from '../../shared/trading/journal-suggestions';
import { journalTradesCsv } from '../../shared/trading/journal-export';
import type { Playbook, TradeChecklistItem } from '../../shared/trading/journal-v2-types';
import { api } from '../api';
import { errorText, fmtPrice } from '../format';
import { AlertIcon, BookmarkIcon, ChevronDownIcon, CloseIcon, DownloadIcon, SearchIcon, ShareIcon, SyncIcon } from '../icons';
import {
  DEFAULT_JOURNAL_FILTERS, JOURNAL_WEEKDAYS, addUniqueValue, buildMonthGrid, calendarDayTotals,
  checklistItemsFromPlaybook, filterJournalTrades, filterPendingSuggestions, fmtJournalPct, fmtJournalR,
  fmtJournalRatio, formatJournalBarTime, formatJournalDate, formatMonthLabel, heatLevel, monthKeyOf,
  addMonths, pickDefaultBookId, setupSuggestions, slugifyChip, toggleChecklistItem, type JournalTradeFilters,
} from './helpers';
import { JournalInsights } from './JournalInsights';
import { PlaybookManager } from './PlaybookManager';
import { ShareReportModal } from './ShareReportModal';
import { TradeSnippets } from './TradeSnippets';
import './journal.css';

export type JournalTabProps = {
  active: boolean;
  onOpenTicker(code: string): void;
};

const TIMEFRAME_LABELS: Record<JournalTimeframe, string> = {
  all: 'All', today: 'Today', '30d': '30D', '90d': '90D', ytd: 'YTD',
};

const EXIT_REASON_LABELS: Record<'manual' | 'sl' | 'tp' | 'reverse', string> = {
  manual: 'Manual', sl: 'Stop loss', tp: 'Take profit', reverse: 'Reverse',
};

function exitReasonLabel(reason: JournalTradeRow['exitReason']): string {
  return reason === null ? '—' : EXIT_REASON_LABELS[reason];
}

/** `up` for positive, `down` for negative, none for zero/null. */
function toneOf(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return '';
  return value > 0 ? 'up' : 'down';
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

/** Case-insensitive add/remove for chip-selected string lists (preserves the user's spelling). */
function toggleChipValue(list: string[], value: string): string[] {
  const key = value.trim().toLowerCase();
  return list.some(v => v.trim().toLowerCase() === key)
    ? list.filter(v => v.trim().toLowerCase() !== key)
    : [...list, value.trim()].filter(v => v !== '');
}

type ReviewDraft = {
  setup: string;
  thesis: string;
  notes: string;
  tags: string[];
  mistakes: string[];
  emotions: string[];
  confidence: number | null;
  followedPlan: boolean | null;
  processGrade: JournalProcessGrade | null;
  reviewStatus: JournalReviewStatus;
};

function draftFromMeta(meta: TradeMetadata): ReviewDraft {
  return {
    setup: meta.setup ?? '',
    thesis: meta.thesis,
    notes: meta.notes,
    tags: [...meta.tags],
    mistakes: [...meta.mistakes],
    emotions: [...meta.emotions],
    confidence: meta.confidence,
    followedPlan: meta.followedPlan,
    processGrade: meta.processGrade,
    reviewStatus: meta.reviewStatus,
  };
}

/** Keep custom mistakes/emotions stored on a trade visible and removable alongside the presets. */
/** Merge comma-separated text from the tag input into the current tags (trimmed, deduped, max 20, max 40 chars). */
function mergePendingTags(tags: readonly string[], raw: string): string[] {
  const out = [...tags];
  for (const part of raw.split(',')) {
    const value = part.trim().slice(0, 40);
    if (value === '') continue;
    if (out.length >= 20) break;
    if (out.some(t => t.toLowerCase() === value.toLowerCase())) continue;
    out.push(value);
  }
  return out;
}

function optionsWithSelected(presets: readonly string[], selected: readonly string[]): string[] {
  const all: string[] = [...presets];
  for (const value of selected) {
    const v = value.trim();
    if (v !== '' && !all.some(o => o.toLowerCase() === v.toLowerCase())) all.push(v);
  }
  return all;
}

function KpiCard({ testId, label, value, tone = '', help, hero = false }: {
  testId: string; label: string; value: string; tone?: string; help: string; hero?: boolean;
}) {
  return (
    <div className={`journal-kpi-card${hero ? ' is-hero' : ''}`} data-testid={testId}>
      <span className="journal-kpi-label">{label}</span>
      <b className={`journal-kpi-value${tone ? ` ${tone}` : ''}`}>{value}</b>
      <span className="journal-kpi-help">{help}</span>
    </div>
  );
}

function Fact({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="journal-fact">
      <dt>{label}</dt>
      <dd className={tone || undefined}>{value}</dd>
    </div>
  );
}

function SegButtons<T extends string | number | boolean | null>({
  label, testId, value, options, disabled = false, onChange,
}: {
  label: string;
  testId: string;
  value: T;
  options: readonly { label: string; value: T }[];
  disabled?: boolean;
  onChange(value: T): void;
}) {
  return (
    <div className="journal-seg" role="group" aria-label={label} data-testid={testId}>
      {options.map(opt => (
        <button
          key={String(opt.value)}
          type="button"
          className="journal-seg-btn"
          aria-pressed={value === opt.value}
          disabled={disabled}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function ChipToggleGroup({
  label, testIdPrefix, presets, selected, readOnly, onToggle,
}: {
  label: string;
  testIdPrefix: string;
  presets: readonly string[];
  selected: readonly string[];
  readOnly: boolean;
  onToggle(value: string): void;
}) {
  const options = optionsWithSelected(presets, selected);
  return (
    <div className="journal-field">
      <span className="journal-field-label">{label}</span>
      <div className="journal-chips" role="group" aria-label={label}>
        {options.map(opt => {
          const active = selected.some(v => v.trim().toLowerCase() === opt.toLowerCase());
          const slug = slugifyChip(opt);
          return (
            <button
              key={`${slug}:${opt}`}
              type="button"
              className={`journal-chip${active ? ' is-on' : ''}`}
              data-testid={`${testIdPrefix}-${slug}`}
              aria-pressed={active}
              disabled={readOnly}
              onClick={() => onToggle(opt)}
            >
              {opt}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BreakdownCard({
  title, testId, rows, currency, empty, limit, ascending = false,
}: {
  title: string;
  testId: string;
  rows: readonly JournalBreakdownRow[];
  currency: Currency;
  empty: string;
  limit: number;
  ascending?: boolean;
}) {
  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => (
      ascending
        ? (a.netPnl - b.netPnl) || a.label.localeCompare(b.label)
        : (b.netPnl - a.netPnl) || a.label.localeCompare(b.label)
    ));
    return copy.slice(0, limit);
  }, [rows, ascending, limit]);
  const maxAbs = useMemo(
    () => sorted.reduce((m, row) => Math.max(m, Math.abs(row.netPnl)), 0),
    [sorted],
  );

  return (
    <section className="journal-card journal-breakdown" data-testid={testId}>
      <div className="journal-card-head">
        <h2>{title}</h2>
      </div>
      {sorted.length === 0 ? (
        <div className="journal-empty journal-empty-sm">{empty}</div>
      ) : (
        <ul className="journal-bd-list">
          {sorted.map(row => {
            const barTone = toneOf(row.netPnl) || 'is-flat';
            const barWidth = maxAbs > 0
              ? Math.max(4, Math.round((Math.abs(row.netPnl) / maxAbs) * 100))
              : 0;
            return (
              <li key={row.key} className="journal-bd-row">
                <span className="journal-bd-label" title={row.label}>{row.label}</span>
                <span className={`journal-bd-pnl ${toneOf(row.netPnl)}`}>{fmtPaperMoney(row.netPnl, currency, true)}</span>
                <span className="journal-bd-trades">{plural(row.trades, 'trade')}</span>
                <span className="journal-bd-track" aria-hidden="true">
                  <i className={barTone} style={{ width: `${barWidth}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Pure SVG equity curve from the analytics points (starts at cumulativeNet 0). */
function EquityCurveCard({ analytics, currency }: { analytics: JournalBookAnalytics; currency: Currency }) {
  const points = analytics.equityCurve;
  if (points.length < 2) {
    return (
      <section className="journal-card journal-curve-card" data-testid="journal-equity-curve">
        <div className="journal-card-head">
          <h2>Equity curve</h2>
          <span className="journal-card-sub">Cumulative net P&amp;L</span>
        </div>
        <div className="journal-empty">No closed trades in this range</div>
      </section>
    );
  }

  const values = points.map(p => p.cumulativeNet);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min;
  const last = values[values.length - 1] ?? 0;
  const W = 600;
  const H = 266;
  const padX = 10;
  const padY = 18;
  const plotH = H - padY * 2;
  const x = (i: number): number => padX + (i / (points.length - 1)) * (W - padX * 2);
  const y = (v: number): number => (span === 0 ? padY + plotH / 2 : padY + ((max - v) / span) * plotH);
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)} ${y(p.cumulativeNet).toFixed(2)}`).join(' ');
  const zeroY = y(0);
  const area = `${line} L${x(points.length - 1).toFixed(2)} ${zeroY.toFixed(2)} L${x(0).toFixed(2)} ${zeroY.toFixed(2)} Z`;
  const curveTone = last > 0 ? 'is-up' : last < 0 ? 'is-down' : 'is-flat';
  const ariaLabel = `Equity curve: current ${fmtPaperMoney(last, currency, true)} from ${plural(analytics.kpi.tradeCount, 'closed trade')}`;

  return (
    <section className="journal-card journal-curve-card" data-testid="journal-equity-curve">
      <div className="journal-card-head">
        <h2>Equity curve</h2>
        <span className="journal-card-sub">Cumulative net P&amp;L · {plural(analytics.kpi.tradeCount, 'closed trade')}</span>
      </div>
      <div className="journal-curve-labels">
        <span>Min <b className={toneOf(min)}>{fmtPaperMoney(min, currency, true)}</b></span>
        <span>Max <b className={toneOf(max)}>{fmtPaperMoney(max, currency, true)}</b></span>
        <span>Current <b className={toneOf(last)}>{fmtPaperMoney(last, currency, true)}</b></span>
      </div>
      <svg className="journal-curve-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
        <defs>
          <linearGradient id="journal-curve-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" className={`journal-curve-stop ${curveTone}`} />
            <stop offset="100%" className={`journal-curve-stop-end ${curveTone}`} />
          </linearGradient>
        </defs>
        {span > 0 && [0.25, 0.5, 0.75].map(frac => {
          const gy = y(max - span * frac);
          return (
            <line
              key={frac}
              className="journal-curve-gridline"
              x1={padX}
              x2={W - padX}
              y1={gy}
              y2={gy}
            />
          );
        })}
        <line className="journal-curve-zero" x1={padX} x2={W - padX} y1={zeroY} y2={zeroY} />
        <path className={`journal-curve-area ${curveTone}`} style={{ fill: 'url(#journal-curve-fill)' }} d={area} />
        <path className={`journal-curve-line ${curveTone}`} d={line} />
        {points.map((p, i) => (
          <circle
            key={p.tradeId ?? `start-${i}`}
            className={`journal-curve-dot ${curveTone}${i === points.length - 1 ? ' is-last' : ''}`}
            cx={x(i)}
            cy={y(p.cumulativeNet)}
            r={i === points.length - 1 ? 3.8 : 1.8}
          />
        ))}
      </svg>
    </section>
  );
}

/** Month-navigable Monday-first calendar heatmap of daily net P&L. Days with trades show the compact
 *  day P&L and can be clicked to filter the closed trades below to that day. */
function CalendarCard({
  days, asOfDate, monthKey, onMonthChange, currency, selectedDay, onSelectDay,
}: {
  days: readonly JournalCalendarDay[];
  asOfDate: number;
  monthKey: number | null;
  onMonthChange(month: number): void;
  currency: Currency;
  selectedDay: number | null;
  onSelectDay(day: number): void;
}) {
  const activeMonth = monthKey ?? monthKeyOf(asOfDate);
  const totals = calendarDayTotals(activeMonth, days);
  const grid = buildMonthGrid(activeMonth);

  let maxAbs = 0;
  let monthNet = 0;
  let monthTrades = 0;
  totals.forEach(day => {
    maxAbs = Math.max(maxAbs, Math.abs(day.netPnl));
    monthNet += day.netPnl;
    monthTrades += day.tradeCount;
  });

  const monthTitle = formatMonthLabel(activeMonth);

  return (
    <section className="journal-card journal-calendar-card" data-testid="journal-calendar">
      <div className="journal-card-head journal-cal-head">
        <div>
          <h2>Calendar</h2>
          <span className="journal-card-sub">Daily net P&amp;L · click a trading day to filter trades</span>
        </div>
        <div className="journal-cal-nav">
          <button
            type="button"
            className="journal-icon-btn"
            aria-label="Previous month"
            data-testid="journal-calendar-prev"
            onClick={() => onMonthChange(addMonths(activeMonth, -1))}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <b className="journal-cal-month" data-testid="journal-calendar-month">{monthTitle}</b>
          <button
            type="button"
            className="journal-icon-btn"
            aria-label="Next month"
            data-testid="journal-calendar-next"
            onClick={() => onMonthChange(addMonths(activeMonth, 1))}
          >
            <span aria-hidden="true">›</span>
          </button>
        </div>
      </div>

      <div className="journal-cal-summary">
        <span className={monthTrades > 0 ? toneOf(monthNet) : ''} data-testid="journal-calendar-total">
          {monthTrades > 0
            ? `${fmtPaperMoney(monthNet, currency, true)} · ${plural(monthTrades, 'trade')}`
            : 'No closed trades this month'}
        </span>
      </div>

      <div className="journal-cal-grid" role="group" aria-label={`${monthTitle} daily P&L heatmap`}>
        {JOURNAL_WEEKDAYS.map(dow => (
          <div key={dow} className="journal-cal-dow">{dow}</div>
        ))}
        {grid.map((dateKey, idx) => {
          if (dateKey === null) {
            return <div key={`blank-${idx}`} className="journal-cal-cell is-blank" aria-hidden="true" />;
          }
          const entry = totals.get(dateKey);
          const dayNum = dateKey % 100;
          if (!entry || entry.tradeCount === 0) {
            return (
              <div
                key={dateKey}
                className="journal-cal-cell is-none heat-0"
                data-date={dateKey}
                title={`${formatJournalDate(dateKey)} — No closed trades`}
              >
                <span className="journal-cal-daynum">{dayNum}</span>
              </div>
            );
          }
          const level = heatLevel(entry.netPnl, maxAbs);
          const tone = entry.netPnl > 0 ? 'is-up' : entry.netPnl < 0 ? 'is-down' : 'is-flat';
          const selected = selectedDay === dateKey;
          const title = `${formatJournalDate(dateKey)} — ${fmtPaperMoney(entry.netPnl, currency, true)} · ${plural(entry.tradeCount, 'trade')}`;
          return (
            <button
              key={dateKey}
              type="button"
              className={`journal-cal-cell is-trade ${tone} heat-${level}${selected ? ' is-selected' : ''}`}
              data-date={dateKey}
              data-testid="journal-calendar-day"
              title={`${title}. ${selected ? 'Click to clear the day filter.' : 'Click to filter trades on this day.'}`}
              aria-label={`${title}. ${selected ? 'Clear day filter' : 'Filter trades on this day'}`}
              aria-pressed={selected}
              onClick={() => onSelectDay(dateKey)}
            >
              <span className="journal-cal-daynum">{dayNum}</span>
              <span className="journal-cal-pnl">{fmtPillPnl(entry.netPnl, currency)}</span>
            </button>
          );
        })}
      </div>

      <div className="journal-cal-legend" aria-hidden="true">
        <span>Loss</span>
        {[4, 3, 2, 1].map(level => <i key={`d${level}`} className={`journal-cal-swatch is-down heat-${level}`} />)}
        <i className="journal-cal-swatch is-none heat-0" />
        {[1, 2, 3, 4].map(level => <i key={`u${level}`} className={`journal-cal-swatch is-up heat-${level}`} />)}
        <span>Profit</span>
      </div>
    </section>
  );
}

export function JournalTab({ active, onOpenTicker }: JournalTabProps) {
  const [books, setBooks] = useState<JournalBookSummary[]>([]);
  const [booksLoaded, setBooksLoaded] = useState(false);
  const [booksLoading, setBooksLoading] = useState(false);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<JournalTimeframe>('all');
  const [detail, setDetail] = useState<JournalBookDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [filters, setFilters] = useState<JournalTradeFilters>(DEFAULT_JOURNAL_FILTERS);
  const [monthKey, setMonthKey] = useState<number | null>(null);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  // Journal v2: playbooks, per-trade checklist draft, modals and export error.
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [checklistDraft, setChecklistDraft] = useState<TradeChecklistItem[] | null>(null);
  const [checklistPlaybookId, setChecklistPlaybookId] = useState<string | null>(null);
  const [checklistDirty, setChecklistDirty] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const booksSeq = useRef(0);
  const detailSeq = useRef(0);
  const playbooksSeq = useRef(0);
  const drawerRef = useRef<HTMLElement | null>(null);
  const tradesRef = useRef<HTMLElement | null>(null);
  const draftTradeIdRef = useRef<string | null>(null);
  const checklistTradeIdRef = useRef<string | null>(null);
  const prevChecklistViewRef = useRef<JournalBookDetail | null>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const savingRef = useRef(false);

  // Playbooks (Journal v2): loaded on activation/refresh; failures are ignored so the v1 journal still works.
  const reloadPlaybooks = useCallback(async (): Promise<void> => {
    const seq = ++playbooksSeq.current;
    try {
      const list = await api.journalListPlaybooks({ includeArchived: true });
      if (seq === playbooksSeq.current) setPlaybooks(list);
    } catch {
      // Playbook APIs may be unavailable (e.g. not implemented yet); keep the current list.
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void reloadPlaybooks();
  }, [active, reloadNonce, reloadPlaybooks]);

  useEffect(() => {
    if (!active) {
      setPlaybooksOpen(false);
      setShareOpen(false);
    }
  }, [active]);

  // Books list: loaded on activation and every manual refresh/retry. Keeps the selected book when it is still listed
  // (including archived books); otherwise falls back to active IDR → first active → first archived.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const seq = ++booksSeq.current;
    setError(null);
    setSavedNotice(false);
    setBooksLoading(true);
    api.journalGetBooks().then(
      list => {
        if (cancelled || seq !== booksSeq.current) return;
        setBooks(list);
        setBooksLoaded(true);
        setBooksLoading(false);
        setError(null);
        setSelectedBookId(prev => (
          prev !== null && list.some(b => b.id === prev) ? prev : pickDefaultBookId(list)
        ));
      },
      e => {
        if (cancelled || seq !== booksSeq.current) return;
        setBooksLoading(false);
        setError(errorText(e));
      },
    );
    return () => { cancelled = true; };
  }, [active, reloadNonce]);

  // Detail: loaded whenever the selected book, timeframe or refresh nonce changes while the tab is active.
  useEffect(() => {
    if (!active || selectedBookId === null) return;
    let cancelled = false;
    const seq = ++detailSeq.current;
    setError(null);
    setDetailLoading(true);
    api.journalGetBook({ bookId: selectedBookId, timeframe }).then(
      res => {
        if (cancelled || seq !== detailSeq.current) return;
        setDetail(res);
        setDetailLoading(false);
        setError(null);
      },
      e => {
        if (cancelled || seq !== detailSeq.current) return;
        setDetailLoading(false);
        setError(errorText(e));
      },
    );
    return () => { cancelled = true; };
  }, [active, selectedBookId, timeframe, reloadNonce]);

  // Re-fetch the current book detail after a save without clearing the table/drawer; stale responses are ignored.
  const reloadDetail = useCallback(async (bookId: string, tf: JournalTimeframe): Promise<boolean> => {
    const seq = ++detailSeq.current;
    setDetailLoading(true);
    setError(null);
    try {
      const res = await api.journalGetBook({ bookId, timeframe: tf });
      if (seq !== detailSeq.current) return false;
      setDetail(res);
      setDetailLoading(false);
      setError(null);
      return true;
    } catch (e) {
      if (seq !== detailSeq.current) return false;
      setDetailLoading(false);
      setError(errorText(e));
      return false;
    }
  }, []);

  // Only show detail that matches the current book + timeframe, so switching never flashes another book's data.
  const view = useMemo(
    () => (
      detail !== null && selectedBookId !== null
      && detail.book.id === selectedBookId && detail.analytics.timeframe === timeframe
        ? detail
        : null
    ),
    [detail, selectedBookId, timeframe],
  );

  const selectedTrade = useMemo(
    () => (view !== null && selectedTradeId !== null
      ? view.analytics.trades.find(t => t.id === selectedTradeId) ?? null
      : null),
    [view, selectedTradeId],
  );

  const filteredTrades = useMemo(
    () => filterJournalTrades(view?.analytics.trades ?? [], filters),
    [view, filters],
  );
  const setups = useMemo(() => setupSuggestions(view?.analytics.trades ?? []), [view]);

  // Initialize the review draft and checklist draft only when a different trade is opened. A fresh detail
  // response for the same trade (tab reactivation, refresh, post-save reload) must not wipe unsaved edits.
  useEffect(() => {
    if (selectedTrade === null) {
      setDraft(null);
      draftTradeIdRef.current = null;
      checklistTradeIdRef.current = null;
      setChecklistDraft(null);
      setChecklistPlaybookId(null);
      setChecklistDirty(false);
      return;
    }
    if (draftTradeIdRef.current !== selectedTrade.id) {
      draftTradeIdRef.current = selectedTrade.id;
      setDraft(draftFromMeta(selectedTrade.meta));
      setSaveError(null);
      const savedChecklist = view?.checklists?.[selectedTrade.id];
      checklistTradeIdRef.current = selectedTrade.id;
      setChecklistPlaybookId(savedChecklist?.playbookId ?? null);
      setChecklistDraft(savedChecklist ? savedChecklist.items.map(item => ({ ...item })) : null);
      setChecklistDirty(false);
    }
  }, [selectedTrade, view]);

  // When a fresh detail payload arrives for the open trade, adopt its saved checklist snapshot unless the
  // user has unsaved checklist edits (mirrors the review draft guard above).
  useEffect(() => {
    const previousView = prevChecklistViewRef.current;
    prevChecklistViewRef.current = view;
    if (previousView === view) return;
    if (selectedTradeId === null || checklistDirty) return;
    if (checklistTradeIdRef.current !== selectedTradeId) return;
    const savedChecklist = view?.checklists?.[selectedTradeId];
    if (savedChecklist) {
      setChecklistPlaybookId(savedChecklist.playbookId);
      setChecklistDraft(savedChecklist.items.map(item => ({ ...item })));
    }
  }, [view, selectedTradeId, checklistDirty]);

  useEffect(() => {
    setTagInput('');
  }, [selectedTradeId]);

  // Focus the drawer when a trade is opened, and close on Escape while the tab is visible.
  useEffect(() => {
    if (active && selectedTradeId !== null && drawerRef.current !== null) drawerRef.current.focus();
  }, [active, selectedTradeId]);

  const closeDrawer = useCallback(() => {
    if (savingRef.current) return;
    setSelectedTradeId(null);
    setDraft(null);
    draftTradeIdRef.current = null;
    checklistTradeIdRef.current = null;
    setChecklistDraft(null);
    setChecklistPlaybookId(null);
    setChecklistDirty(false);
    setSavedNotice(false);
    setSaveError(null);
    const target = lastFocusRef.current;
    lastFocusRef.current = null;
    if (target !== null) requestAnimationFrame(() => target.focus?.());
  }, []);

  // Focus trap, Escape-to-close (not mid-save), and focus restore for the modal trade drawer.
  useEffect(() => {
    if (!active || selectedTradeId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!savingRef.current) closeDrawer();
        return;
      }
      if (e.key !== 'Tab') return;
      const drawer = drawerRef.current;
      if (drawer === null) return;
      const focusables = Array.from(drawer.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ));
      if (focusables.length === 0) {
        e.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === first || activeEl === drawer || !(activeEl instanceof Node && drawer.contains(activeEl))) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || !(activeEl instanceof Node && drawer.contains(activeEl))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, selectedTradeId, closeDrawer]);

  function openTrade(id: string, trigger?: HTMLElement | null) {
    lastFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSelectedTradeId(id);
    setSavedNotice(false);
    setSaveError(null);
    setTagInput('');
    const trade = view?.analytics.trades.find(t => t.id === id);
    if (trade) {
      draftTradeIdRef.current = id;
      setDraft(draftFromMeta(trade.meta));
    }
    const savedChecklist = view?.checklists?.[id];
    checklistTradeIdRef.current = id;
    setChecklistPlaybookId(savedChecklist?.playbookId ?? null);
    setChecklistDraft(savedChecklist ? savedChecklist.items.map(item => ({ ...item })) : null);
    setChecklistDirty(false);
  }

  function refresh() {
    setSavedNotice(false);
    setReloadNonce(n => n + 1);
  }

  function selectBook(id: string) {
    if (id === selectedBookId || savingRef.current) return;
    setSelectedBookId(id);
    setSelectedTradeId(null);
    setDraft(null);
    draftTradeIdRef.current = null;
    checklistTradeIdRef.current = null;
    setChecklistDraft(null);
    setChecklistPlaybookId(null);
    setChecklistDirty(false);
    setSavedNotice(false);
    setSaveError(null);
    setExportError(null);
    setMonthKey(null);
    setFilters(prev => (prev.day === null ? prev : { ...prev, day: null }));
  }

  function selectTimeframe(tf: JournalTimeframe) {
    if (tf === timeframe || savingRef.current) return;
    setTimeframe(tf);
    setSavedNotice(false);
    setSaveError(null);
    setExportError(null);
    setSelectedTradeId(null);
    setDraft(null);
    draftTradeIdRef.current = null;
    checklistTradeIdRef.current = null;
    setChecklistDraft(null);
    setChecklistPlaybookId(null);
    setChecklistDirty(false);
    setFilters(prev => (prev.day === null ? prev : { ...prev, day: null }));
  }

  /** Clicking a calendar trading day toggles the closed-trades day filter; selecting scrolls down to the table. */
  function selectCalendarDay(day: number) {
    const clearing = filters.day === day;
    setSavedNotice(false);
    setFilters(prev => ({ ...prev, day: prev.day === day ? null : day }));
    if (clearing) return;
    requestAnimationFrame(() => {
      const target = tradesRef.current;
      if (target === null) return;
      const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
  }

  function updateDraft(partial: Partial<ReviewDraft>) {
    setSavedNotice(false);
    setDraft(prev => (prev === null ? prev : { ...prev, ...partial }));
  }

  async function handleExportCsv() {
    if (view === null) return;
    setExportError(null);
    try {
      const slug = slugifyChip(view.book.name) || 'book';
      await api.exportCsv(journalTradesCsv(filteredTrades), `journal-${slug}-${timeframe}.csv`);
    } catch (err) {
      setExportError(errorText(err));
    }
  }

  function commitTags(raw: string) {
    if (!draft) return;
    const merged = mergePendingTags(draft.tags, raw);
    const changed = merged.length !== draft.tags.length;
    setTagInput('');
    if (changed) updateDraft({ tags: merged });
  }

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (view === null || selectedTrade === null || draft === null) return;
    if (view.book.status === 'archived' || saving || savingRef.current) return;
    const bookId = view.book.id;
    const tf = timeframe;
    const tradeId = selectedTrade.id;
    const checklistToSave = checklistDraft;
    const checklistBook = checklistPlaybookId;
    const setup = draft.setup.trim();
    // Text typed in the tag box but not yet committed with Enter/comma is still part of this save.
    const tags = mergePendingTags(draft.tags, tagInput);
    const patch: TradeMetadataPatch = {
      setup: setup === '' ? null : setup,
      thesis: draft.thesis,
      notes: draft.notes,
      tags,
      mistakes: [...draft.mistakes],
      emotions: [...draft.emotions],
      confidence: draft.confidence,
      followedPlan: draft.followedPlan,
      processGrade: draft.processGrade,
      reviewStatus: draft.reviewStatus,
    };
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      const savedMeta = await api.journalUpdateTradeMeta({ bookId, tradeId, patch });
      if (draftTradeIdRef.current === tradeId) {
        setDraft(draftFromMeta(savedMeta));
        setTagInput('');
      }
      if (checklistToSave !== null) {
        await api.journalSaveTradeChecklist({
          bookId,
          tradeId,
          playbookId: checklistBook,
          items: checklistToSave,
        });
        setChecklistDirty(false);
      }
      const ok = await reloadDetail(bookId, tf);
      if (ok) setSavedNotice(true);
      else setSaveError('Saved, but the trade could not be refreshed. Use Refresh to reload.');
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const activeBooks = books.filter(b => b.status === 'active');
  const archivedBooks = books.filter(b => b.status === 'archived');
  const activePlaybooks = playbooks.filter(p => p.archivedAt === null);
  const busy = booksLoading || detailLoading || (!booksLoaded && error === null)
    || (selectedBookId !== null && view === null && error === null);
  const currency: Currency = view?.book.currency ?? 'IDR';

  return (
    <div className="journal-tab" data-testid="journal-tab">
      <header className="journal-header">
        <div className="journal-title-wrap">
          <h1 className="journal-title">Journal</h1>
          <p className="journal-subtitle">Trade reviews, P&amp;L and behaviour — stored locally</p>
        </div>
        <div className="journal-controls">
          <div className="journal-book-wrap">
            <select
              className="journal-book-select"
              data-testid="journal-book-select"
              aria-label="Journal book"
              value={selectedBookId ?? ''}
              disabled={booksLoading || detailLoading || saving || books.length === 0}
              onChange={e => selectBook(e.target.value)}
            >
              {selectedBookId === null && <option value="">Select book…</option>}
              {activeBooks.length > 0 && (
                <optgroup label="Active">
                  {activeBooks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </optgroup>
              )}
              {archivedBooks.length > 0 && (
                <optgroup label="Archived">
                  {archivedBooks.map(b => <option key={b.id} value={b.id}>{b.name} (archived)</option>)}
                </optgroup>
              )}
            </select>
            <ChevronDownIcon size={14} />
          </div>
          <div className="seg journal-tf" role="group" aria-label="Timeframe">
            {JOURNAL_TIMEFRAMES.map(tf => (
              <button
                key={tf}
                type="button"
                data-testid={`journal-tf-${tf}`}
                aria-pressed={timeframe === tf}
                disabled={saving || view === null}
                onClick={() => selectTimeframe(tf)}
              >
                {TIMEFRAME_LABELS[tf]}
              </button>
            ))}
          </div>
          <span className="journal-controls-sep" aria-hidden="true" />
          <button
            type="button"
            className="journal-refresh-btn"
            data-testid="journal-playbooks-btn"
            onClick={() => setPlaybooksOpen(true)}
          >
            <BookmarkIcon size={14} />
            Playbooks
          </button>
          <button
            type="button"
            className="journal-refresh-btn"
            data-testid="journal-share-report"
            disabled={view === null || saving}
            onClick={() => setShareOpen(true)}
          >
            <ShareIcon size={14} />
            Share report
          </button>
          <button
            type="button"
            className="journal-refresh-btn journal-refresh-icon-btn"
            data-testid="journal-refresh"
            disabled={booksLoading || detailLoading || saving}
            onClick={refresh}
          >
            <SyncIcon size={14} />
            Refresh
          </button>
        </div>
      </header>

      <div className="journal-scroll">
        {error !== null && (
          <div className="journal-error" role="alert">
            <AlertIcon size={15} />
            <span className="journal-error-text">{error}</span>
            <button type="button" className="journal-retry-btn" data-testid="journal-retry" onClick={refresh} disabled={booksLoading || detailLoading}>
              Retry
            </button>
          </div>
        )}

        {view === null ? (
          busy ? (
            <div className="journal-state" role="status" data-testid="journal-loading">
              <span className="journal-spinner" aria-hidden="true" />
              Loading journal…
            </div>
          ) : error === null && booksLoaded && books.length === 0 ? (
            <div className="journal-state" data-testid="journal-empty">
              No paper books yet. Place a paper trade to start your journal.
            </div>
          ) : error === null && booksLoaded ? (
            <div className="journal-state">Select a book to view its journal.</div>
          ) : null
        ) : (
          <>
            {(() => {
              const a = view.analytics;
              const kpi = a.kpi;
              const bookCurrency = view.book.currency;
              const pfTone = kpi.profitFactor === null
                ? ''
                : kpi.profitFactor > 1 ? 'up' : kpi.profitFactor < 1 ? 'down' : '';
              return (
                <>
                  <section className="journal-summary-card" data-testid="journal-kpis" aria-busy={detailLoading}>
                    <div className="journal-kpi-heroes">
                      <KpiCard
                        hero
                        testId="journal-kpi-net"
                        label="Net P&L"
                        value={fmtPaperMoney(kpi.netPnl, bookCurrency, true)}
                        tone={toneOf(kpi.netPnl)}
                        help={`Realized ${fmtPaperMoney(kpi.realizedPnl, bookCurrency, true)} · Open ${fmtPaperMoney(kpi.openPnl, bookCurrency, true)}`}
                      />
                      <KpiCard
                        hero
                        testId="journal-kpi-equity"
                        label="Equity"
                        value={fmtPaperMoney(kpi.equity, bookCurrency)}
                        help={`Cash + open P&L · n = ${kpi.tradeCount}`}
                      />
                    </div>
                    <div className="journal-kpi-metrics">
                      <KpiCard
                        testId="journal-kpi-winrate"
                        label="Win rate"
                        value={fmtJournalPct(kpi.winRate, 1)}
                        help={`${kpi.winCount}W · ${kpi.lossCount}L · n = ${kpi.tradeCount}`}
                      />
                      <KpiCard
                        testId="journal-kpi-profitfactor"
                        label="Profit factor"
                        value={fmtJournalRatio(kpi.profitFactor)}
                        tone={pfTone}
                        help={`Gross wins ÷ gross losses · n = ${kpi.tradeCount}`}
                      />
                      <KpiCard
                        testId="journal-kpi-expectancy"
                        label="Expectancy"
                        value={kpi.expectancy === null ? '—' : fmtPaperMoney(kpi.expectancy, bookCurrency, true)}
                        tone={toneOf(kpi.expectancy)}
                        help={`Per closed trade · n = ${kpi.tradeCount}`}
                      />
                      <KpiCard
                        testId="journal-kpi-avgr"
                        label="Avg R"
                        value={fmtJournalR(kpi.avgR)}
                        tone={toneOf(kpi.avgR)}
                        help={`Expectancy ${fmtJournalR(kpi.expectancyR)} · n = ${kpi.tradeCount}`}
                      />
                      <KpiCard
                        testId="journal-kpi-drawdown"
                        label="Max drawdown"
                        value={fmtJournalPct(kpi.maxDrawdownPct, 1)}
                        tone={kpi.maxDrawdownPct > 0 ? 'down' : ''}
                        help={`Peak-to-trough · n = ${kpi.tradeCount}`}
                      />
                      <KpiCard
                        testId="journal-kpi-fees"
                        label="Fees"
                        value={fmtPaperMoney(kpi.fees, bookCurrency)}
                        help={`Gross ${fmtPaperMoney(kpi.grossPnl, bookCurrency, true)} · n = ${kpi.tradeCount}`}
                      />
                    </div>
                  </section>

                  {a.openPositions.length > 0 && (
                    <section className="journal-card journal-positions" data-testid="journal-open-positions">
                      <div className="journal-card-head">
                        <h2>Open positions</h2>
                        <span className="journal-card-sub">{plural(a.openPositions.length, 'open position')} · not in timeframe KPIs</span>
                      </div>
                      <div className="journal-table-wrap">
                        <table className="journal-table journal-positions-table">
                          <thead>
                            <tr>
                              <th>Ticker</th>
                              <th>Side</th>
                              <th className="num">Qty</th>
                              <th className="num">Entry</th>
                              <th className="num">Mark</th>
                              <th className="num">Unrealized P&amp;L</th>
                              <th>SL / TP</th>
                              <th aria-label="Actions" />
                            </tr>
                          </thead>
                          <tbody>
                            {a.openPositions.map(p => (
                              <tr key={p.tradeId}>
                                <td className="journal-ticker"><span className="journal-ticker-badge">{bareCode(p.code)}</span></td>
                                <td>
                                  <span className={`journal-side ${p.side === 'long' ? 'is-long' : 'is-short'}`}>
                                    {p.side === 'long' ? 'Long' : 'Short'}
                                  </span>
                                </td>
                                <td className="num" title={fmtPaperQtyLong(p.qty, p.code)}>{fmtPaperQty(p.qty, p.code)}</td>
                                <td className="num">{fmtPrice(p.avgEntry)}</td>
                                <td className="num">{fmtPrice(p.mark)}</td>
                                <td className={`num ${toneOf(p.unrealizedPnl)}`}>
                                  {fmtPaperMoney(p.unrealizedPnl, bookCurrency, true)}
                                  {' '}
                                  <span className="journal-muted">({fmtSignedPct(p.unrealizedPct)})</span>
                                </td>
                                <td className="journal-sl-tp">
                                  <span>SL {p.sl !== null ? fmtPrice(p.sl) : '—'}</span>
                                  <span>TP {p.tp !== null ? fmtPrice(p.tp) : '—'}</span>
                                </td>
                                <td className="num">
                                  <button
                                    type="button"
                                    className="journal-link-btn"
                                    data-testid="journal-open-position"
                                    onClick={() => onOpenTicker(p.code)}
                                  >
                                    Open chart
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  <div className="journal-overview-grid">
                    <EquityCurveCard analytics={a} currency={bookCurrency} />
                    <CalendarCard
                      days={a.calendar}
                      asOfDate={view.asOfDate}
                      monthKey={monthKey}
                      onMonthChange={setMonthKey}
                      currency={bookCurrency}
                      selectedDay={filters.day}
                      onSelectDay={selectCalendarDay}
                    />
                  </div>

                  <div className="journal-breakdown-grid">
                    <BreakdownCard
                      title="Top symbols"
                      testId="journal-breakdown-symbols"
                      rows={a.bySymbol}
                      currency={bookCurrency}
                      empty="No closed trades in this range"
                      limit={5}
                    />
                    <BreakdownCard
                      title="Setup performance"
                      testId="journal-breakdown-setups"
                      rows={a.bySetup}
                      currency={bookCurrency}
                      empty="No closed trades in this range"
                      limit={6}
                    />
                    <BreakdownCard
                      title="Mistake cost"
                      testId="journal-breakdown-mistakes"
                      rows={a.byMistake}
                      currency={bookCurrency}
                      empty="Tag mistakes in trade reviews"
                      limit={5}
                      ascending
                    />
                    <BreakdownCard
                      title="Exit reasons"
                      testId="journal-breakdown-exit-reasons"
                      rows={a.byExitReason}
                      currency={bookCurrency}
                      empty="No closed trades in this range"
                      limit={6}
                    />
                  </div>

                  <JournalInsights key={`${view.book.id}:${view.analytics.timeframe}`} detail={view} />
                </>
              );
            })()}

            <section className="journal-card journal-trades-card" data-testid="journal-trades" ref={tradesRef}>
              <div className="journal-card-head">
                <h2>Closed trades</h2>
                <span className="journal-card-sub">{view.book.name} · {view.book.currency}</span>
              </div>
              <div className="journal-filters">
                <div className="journal-search">
                  <SearchIcon size={13} />
                  <input
                    type="search"
                    data-testid="journal-filter-search"
                    aria-label="Search ticker"
                    placeholder="Search ticker…"
                    value={filters.search}
                    onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
                  />
                </div>
                <label className="journal-filter-select">
                  <span>Side</span>
                  <select
                    data-testid="journal-filter-side"
                    value={filters.side}
                    onChange={e => setFilters(f => ({ ...f, side: e.target.value as JournalTradeFilters['side'] }))}
                  >
                    <option value="all">All</option>
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                </label>
                <label className="journal-filter-select">
                  <span>Result</span>
                  <select
                    data-testid="journal-filter-result"
                    value={filters.result}
                    onChange={e => setFilters(f => ({ ...f, result: e.target.value as JournalTradeFilters['result'] }))}
                  >
                    <option value="all">All</option>
                    <option value="wins">Wins</option>
                    <option value="losses">Losses</option>
                  </select>
                </label>
                <label className="journal-filter-select">
                  <span>Review</span>
                  <select
                    data-testid="journal-filter-review"
                    value={filters.review}
                    onChange={e => setFilters(f => ({ ...f, review: e.target.value as JournalTradeFilters['review'] }))}
                  >
                    <option value="all">All</option>
                    <option value="reviewed">Reviewed</option>
                    <option value="unreviewed">Unreviewed</option>
                  </select>
                </label>
                {filters.day !== null && (
                  <button
                    type="button"
                    className="journal-day-filter"
                    data-testid="journal-filter-day"
                    title="Clear day filter"
                    aria-label={`Clear day filter for ${formatJournalDate(filters.day)}`}
                    onClick={() => setFilters(f => ({ ...f, day: null }))}
                  >
                    <span>{formatJournalDate(filters.day)}</span>
                    <CloseIcon size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="journal-link-btn journal-export-btn"
                  data-testid="journal-export-csv"
                  disabled={filteredTrades.length === 0}
                  onClick={() => { void handleExportCsv(); }}
                >
                  <DownloadIcon size={13} />
                  Export CSV
                </button>
                <span className="journal-filter-count" data-testid="journal-filter-count">
                  Showing {filteredTrades.length} of {view.analytics.trades.length}
                </span>
              </div>

              {exportError !== null && (
                <div className="journal-form-error journal-export-error" role="alert" data-testid="journal-export-error">
                  {exportError}
                </div>
              )}

              <div className="journal-table-wrap" data-testid="journal-trades-table">
                {filteredTrades.length === 0 ? (
                  <div className="journal-empty" data-testid="journal-trades-empty">
                    {view.analytics.trades.length === 0
                      ? 'No closed trades in this range.'
                      : 'No trades match these filters.'}
                  </div>
                ) : (
                  <table className="journal-table journal-trades-table">
                    <thead>
                      <tr>
                        <th>Date (closed)</th>
                        <th>Ticker</th>
                        <th>Side</th>
                        <th className="num">Qty</th>
                        <th>Entry → Exit</th>
                        <th className="num">R</th>
                        <th className="num">Net P&amp;L</th>
                        <th className="num">Fees</th>
                        <th className="num">Hold</th>
                        <th>Setup / Review</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTrades.map(t => {
                        const setup = t.meta.setup?.trim() ?? '';
                        const reviewed = t.meta.reviewStatus === 'reviewed';
                        return (
                          <tr
                            key={t.id}
                            className={`journal-trade-row${selectedTradeId === t.id ? ' is-selected' : ''}`}
                            data-testid="journal-trade-row"
                            data-trade-id={t.id}
                            tabIndex={0}
                            aria-selected={selectedTradeId === t.id}
                            onClick={e => openTrade(t.id, e.currentTarget)}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                                e.preventDefault();
                                openTrade(t.id, e.currentTarget);
                              }
                            }}
                          >
                            <td className="journal-nowrap">{formatJournalDate(t.exitTime)}</td>
                            <td className="journal-ticker"><span className="journal-ticker-badge">{bareCode(t.code)}</span></td>
                            <td>
                              <span className={`journal-side ${t.side === 'long' ? 'is-long' : 'is-short'}`}>
                                {t.side === 'long' ? 'Long' : 'Short'}
                              </span>
                            </td>
                            <td className="num" title={fmtPaperQtyLong(t.qty, t.code)}>{fmtPaperQty(t.qty, t.code)}</td>
                            <td className="journal-nowrap">
                              {fmtPrice(t.avgEntry)} → {t.avgExit !== null ? fmtPrice(t.avgExit) : '—'}
                            </td>
                            <td className={`num ${toneOf(t.rMultiple)}`}>{fmtJournalR(t.rMultiple)}</td>
                            <td className={`num journal-strong ${toneOf(t.netPnl)}`} title={fmtSignedPct(t.returnPct)}>
                              {fmtPaperMoney(t.netPnl, view.book.currency, true)}
                            </td>
                            <td className="num">{fmtPaperMoney(t.fees, view.book.currency)}</td>
                            <td className="num journal-nowrap">{t.holdingDays === null ? '—' : `${t.holdingDays}d`}</td>
                            <td>
                              <div className="journal-setup-cell">
                                <span className={`journal-setup-name${setup === '' ? ' is-empty' : ''}`}>{setup === '' ? 'No setup' : setup}</span>
                                <span className={`journal-review-badge ${reviewed ? 'is-reviewed' : 'is-unreviewed'}`}>
                                  {reviewed ? 'Reviewed' : 'Unreviewed'}
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {view !== null && selectedTrade !== null && draft !== null && (() => {
        const trade = selectedTrade;
        const tradeCurrency = trade.currency;
        const readOnly = view.book.status === 'archived';
        const formDisabled = readOnly || saving;
        const selectedChecklistPlaybook = checklistPlaybookId === null
          ? null
          : playbooks.find(p => p.id === checklistPlaybookId) ?? null;
        const checklistPlaybookArchived = selectedChecklistPlaybook !== null && selectedChecklistPlaybook.archivedAt !== null;
        const checklistDisabled = formDisabled || checklistPlaybookArchived;
        const suggestions = readOnly
          ? []
          : filterPendingSuggestions(buildTradeReviewSuggestions(trade), draft.mistakes, draft.tags).slice(0, 5);
        return (
          <div
            className="journal-drawer-backdrop"
            onMouseDown={e => { if (e.target === e.currentTarget) closeDrawer(); }}
          >
            <aside
              className="journal-drawer journal-trade-detail"
              data-testid="journal-detail"
              role="dialog"
              aria-modal="true"
              aria-label={`Trade review ${bareCode(trade.code)}`}
              tabIndex={-1}
              ref={drawerRef}
            >
              <div className="journal-drawer-head">
                <div className="journal-drawer-title-row">
                  <div className="journal-drawer-symbol">
                    <b className="journal-drawer-ticker">{bareCode(trade.code)}</b>
                    <span className={`journal-side ${trade.side === 'long' ? 'is-long' : 'is-short'}`}>
                      {trade.side === 'long' ? 'Long' : 'Short'}
                    </span>
                    <span className="journal-drawer-date">{formatJournalDate(trade.exitTime)}</span>
                  </div>
                  <button
                    type="button"
                    className="journal-icon-btn journal-drawer-close"
                    aria-label="Close trade details"
                    data-testid="journal-detail-close"
                    onClick={closeDrawer}
                  >
                    <CloseIcon size={15} />
                  </button>
                </div>
                <div className="journal-drawer-pnl-row">
                  <span className={`journal-drawer-pnl ${toneOf(trade.netPnl)}`}>
                    {fmtPaperMoney(trade.netPnl, tradeCurrency, true)}
                  </span>
                  <span className={`journal-drawer-r ${toneOf(trade.rMultiple)}`}>{fmtJournalR(trade.rMultiple)}</span>
                  <span className={`journal-drawer-ret ${toneOf(trade.netPnl)}`}>{fmtSignedPct(trade.returnPct)}</span>
                </div>
                <div className="journal-drawer-actions">
                  <button
                    type="button"
                    className="journal-open-chart-btn"
                    data-testid="journal-open-chart"
                    onClick={() => onOpenTicker(trade.code)}
                  >
                    Open chart
                  </button>
                  {readOnly && <span className="journal-readonly-note" data-testid="journal-readonly">Archived book is read-only</span>}
                </div>
              </div>

              <div className="journal-drawer-body">
                <TradeSnippets key={trade.id} trade={trade} />
                <dl className="journal-facts">
                  <Fact label="Qty" value={fmtPaperQtyLong(trade.qty, trade.code)} />
                  <Fact label="Avg entry" value={fmtPrice(trade.avgEntry)} />
                  <Fact label="Avg exit" value={trade.avgExit !== null ? fmtPrice(trade.avgExit) : '—'} />
                  <Fact label="Gross P&L" value={fmtPaperMoney(trade.grossPnl, tradeCurrency, true)} tone={toneOf(trade.grossPnl)} />
                  <Fact label="Fees" value={fmtPaperMoney(trade.fees, tradeCurrency)} />
                  <Fact label="Net P&L" value={fmtPaperMoney(trade.netPnl, tradeCurrency, true)} tone={toneOf(trade.netPnl)} />
                  <Fact label="Return %" value={fmtSignedPct(trade.returnPct)} tone={toneOf(trade.netPnl)} />
                  <Fact label="R multiple" value={fmtJournalR(trade.rMultiple)} tone={toneOf(trade.rMultiple)} />
                  {trade.mae !== null && (
                    <Fact label="MAE" value={fmtPaperMoney(trade.mae, tradeCurrency, true)} tone={toneOf(trade.mae)} />
                  )}
                  {trade.mfe !== null && (
                    <Fact label="MFE" value={fmtPaperMoney(trade.mfe, tradeCurrency, true)} tone={toneOf(trade.mfe)} />
                  )}
                  <Fact label="Holding days" value={trade.holdingDays === null ? '—' : String(trade.holdingDays)} />
                  <Fact label="Exit reason" value={exitReasonLabel(trade.exitReason)} />
                  <Fact label="Entry time" value={formatJournalBarTime(trade.entryTime)} />
                  <Fact label="Exit time" value={formatJournalBarTime(trade.exitTime)} />
                </dl>

                <form className="journal-review-form" data-testid="journal-review-form" onSubmit={handleSave}>
                  <div className="journal-form-head">
                    <h3>Review</h3>
                    {readOnly && <span className="journal-readonly-inline">Read-only archive</span>}
                  </div>

                  <label className="journal-field">
                    <span className="journal-field-label">Setup</span>
                    <input
                      type="text"
                      data-testid="journal-setup"
                      list="journal-setup-options"
                      placeholder="e.g. Breakout pullback"
                      maxLength={80}
                      value={draft.setup}
                      disabled={formDisabled}
                      onChange={e => updateDraft({ setup: e.target.value })}
                    />
                    <datalist id="journal-setup-options">
                      {setups.map(s => <option key={s} value={s} />)}
                    </datalist>
                  </label>

                  <label className="journal-field">
                    <span className="journal-field-label">Thesis</span>
                    <textarea
                      data-testid="journal-thesis"
                      rows={3}
                      maxLength={20000}
                      placeholder="Why you took this trade…"
                      value={draft.thesis}
                      disabled={formDisabled}
                      onChange={e => updateDraft({ thesis: e.target.value })}
                    />
                  </label>

                  <label className="journal-field">
                    <span className="journal-field-label">Notes</span>
                    <textarea
                      data-testid="journal-notes"
                      rows={3}
                      maxLength={20000}
                      placeholder="What happened, what you would do differently…"
                      value={draft.notes}
                      disabled={formDisabled}
                      onChange={e => updateDraft({ notes: e.target.value })}
                    />
                  </label>

                  <div className="journal-field journal-checklist-field">
                    <span className="journal-field-label">Playbook checklist</span>
                    <select
                      className="journal-playbook-select"
                      data-testid="journal-playbook-select"
                      aria-label="Playbook checklist"
                      value={checklistPlaybookId ?? ''}
                      disabled={checklistDisabled}
                      onChange={e => {
                        const id = e.target.value;
                        setSavedNotice(false);
                        if (id === '') {
                          setChecklistPlaybookId(null);
                          setChecklistDraft(null);
                          setChecklistDirty(false);
                          return;
                        }
                        const playbook = activePlaybooks.find(p => p.id === id);
                        if (playbook === undefined) return;
                        setChecklistPlaybookId(playbook.id);
                        setChecklistDraft(checklistItemsFromPlaybook(playbook));
                        setChecklistDirty(true);
                      }}
                    >
                      <option value="">No checklist</option>
                      {selectedChecklistPlaybook !== null && selectedChecklistPlaybook.archivedAt !== null && (
                        <option value={selectedChecklistPlaybook.id}>
                          {selectedChecklistPlaybook.name} · v{selectedChecklistPlaybook.version} (archived)
                        </option>
                      )}
                      {activePlaybooks.map(p => (
                        <option key={p.id} value={p.id}>{p.name} · v{p.version}</option>
                      ))}
                    </select>
                    {checklistPlaybookArchived && (
                      <span className="journal-readonly-inline">Archived playbook — checklist is read-only</span>
                    )}
                    {checklistPlaybookId === null && checklistDraft === null && (
                      <span className="journal-muted journal-insights-note">
                        Choose a playbook to snapshot its checklist for this trade.
                      </span>
                    )}
                    {checklistDraft !== null && checklistDraft.length === 0 && (
                      <span className="journal-muted journal-insights-note">This playbook has no checklist items.</span>
                    )}
                    {checklistDraft !== null && checklistDraft.length > 0 && (
                      <ul className="journal-checklist-list" data-testid="journal-checklist">
                        {checklistDraft.map((item, idx) => (
                          <li key={`${item.id}-${idx}`} className="journal-checklist-row">
                            <label className="journal-checklist-label">
                              <input
                                type="checkbox"
                                data-testid={`journal-checklist-item-${idx}`}
                                checked={item.checked}
                                disabled={checklistDisabled}
                                onChange={() => {
                                  setChecklistDraft(prev => (prev === null ? prev : toggleChecklistItem(prev, idx)));
                                  setChecklistDirty(true);
                                  setSavedNotice(false);
                                }}
                              />
                              <span>{item.label}</span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                    {checklistDirty && !readOnly && (
                      <span className="journal-muted journal-insights-note">Unsaved checklist changes — Save to store.</span>
                    )}
                  </div>

                  {!readOnly && (
                    <section className="journal-suggestions" data-testid="journal-suggestions">
                      <div className="journal-form-head">
                        <h3>Suggestions</h3>
                      </div>
                      {suggestions.length === 0 ? (
                        <p className="journal-insights-note">No suggestions right now.</p>
                      ) : (
                        <ul className="journal-suggestion-list">
                          {suggestions.map(suggestion => (
                            <li key={suggestion.id} className="journal-suggestion-row" data-testid="journal-suggestion-row">
                              <div className="journal-suggestion-main">
                                <b className="journal-suggestion-label">{suggestion.label}</b>
                                <span className="journal-suggestion-reason">{suggestion.reason}</span>
                                <span className="journal-suggestion-meta">
                                  Evidence: {suggestion.evidence} · Confidence: {suggestion.confidence}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="journal-secondary-btn journal-suggestion-apply"
                                data-testid={`journal-suggestion-${slugifyChip(suggestion.id)}`}
                                disabled={formDisabled}
                                onClick={() => {
                                  if (suggestion.kind === 'mistake') {
                                    updateDraft({ mistakes: addUniqueValue(draft.mistakes, suggestion.value, 20) });
                                  } else {
                                    updateDraft({ tags: addUniqueValue(draft.tags, suggestion.value, 20) });
                                  }
                                }}
                              >
                                Apply
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="journal-insights-note">
                        Rule-based suggestions from this trade&apos;s data. Apply only if accurate, then Save.
                      </p>
                    </section>
                  )}

                  <div className="journal-field">
                    <span className="journal-field-label">Tags</span>
                    <div className="journal-tags" data-testid="journal-tags">
                      {draft.tags.map((tag, i) => (
                        <span key={`${tag}-${i}`} className="journal-tag-chip">
                          <span>{tag}</span>
                          <button
                            type="button"
                            className="journal-chip-x"
                            aria-label={`Remove tag ${tag}`}
                            disabled={formDisabled}
                            onClick={() => updateDraft({ tags: draft.tags.filter((_, idx) => idx !== i) })}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        className="journal-tag-input"
                        data-testid="journal-tags-input"
                        aria-label="Add tag"
                        placeholder={draft.tags.length > 0 ? 'Add tag…' : 'Add tags (Enter or comma)'}
                        value={tagInput}
                        disabled={formDisabled}
                        onChange={e => {
                          const v = e.target.value;
                          if (v.includes(',')) commitTags(v);
                          else setTagInput(v);
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ',') {
                            e.preventDefault();
                            commitTags(tagInput);
                          } else if (e.key === 'Backspace' && tagInput === '' && draft.tags.length > 0 && !formDisabled) {
                            updateDraft({ tags: draft.tags.slice(0, -1) });
                          }
                        }}
                      />
                    </div>
                  </div>

                  <ChipToggleGroup
                    label="Mistakes"
                    testIdPrefix="journal-mistake"
                    presets={JOURNAL_MISTAKES}
                    selected={draft.mistakes}
                    readOnly={formDisabled}
                    onToggle={opt => updateDraft({ mistakes: toggleChipValue(draft.mistakes, opt) })}
                  />

                  <ChipToggleGroup
                    label="Emotions"
                    testIdPrefix="journal-emotion"
                    presets={JOURNAL_EMOTIONS}
                    selected={draft.emotions}
                    readOnly={formDisabled}
                    onToggle={opt => updateDraft({ emotions: toggleChipValue(draft.emotions, opt) })}
                  />

                  <div className="journal-field">
                    <span className="journal-field-label">Confidence</span>
                    <SegButtons
                      label="Confidence"
                      testId="journal-confidence"
                      value={draft.confidence}
                      disabled={formDisabled}
                      options={[1, 2, 3, 4, 5].map(n => ({ label: String(n), value: n as number | null }))}
                      onChange={v => updateDraft({ confidence: v === draft.confidence ? null : v })}
                    />
                  </div>

                  <div className="journal-field">
                    <span className="journal-field-label">Followed plan</span>
                    <SegButtons
                      label="Followed plan"
                      testId="journal-followed-plan"
                      value={draft.followedPlan}
                      disabled={formDisabled}
                      options={[
                        { label: 'Yes', value: true },
                        { label: 'No', value: false },
                        { label: 'Unset', value: null },
                      ]}
                      onChange={v => updateDraft({ followedPlan: v })}
                    />
                  </div>

                  <div className="journal-field">
                    <span className="journal-field-label">Process grade</span>
                    <SegButtons
                      label="Process grade"
                      testId="journal-process-grade"
                      value={draft.processGrade}
                      disabled={formDisabled}
                      options={[
                        ...JOURNAL_PROCESS_GRADES.map(g => ({ label: g, value: g as JournalProcessGrade | null })),
                        { label: 'Unset', value: null },
                      ]}
                      onChange={v => updateDraft({ processGrade: v })}
                    />
                  </div>

                  <div className="journal-field">
                    <span className="journal-field-label">Review status</span>
                    <SegButtons
                      label="Review status"
                      testId="journal-review-status"
                      value={draft.reviewStatus}
                      disabled={formDisabled}
                      options={JOURNAL_REVIEW_STATUSES.map(s => ({
                        label: s === 'reviewed' ? 'Reviewed' : 'Unreviewed',
                        value: s as JournalReviewStatus,
                      }))}
                      onChange={v => updateDraft({ reviewStatus: v })}
                    />
                  </div>

                  {saveError !== null && <div className="journal-form-error" role="alert">{saveError}</div>}
                  {savedNotice && <div className="journal-saved" role="status" data-testid="journal-saved">Saved</div>}

                  <div className="journal-form-actions">
                    <button
                      type="submit"
                      className="btn-primary journal-save-btn"
                      data-testid="journal-save"
                      disabled={formDisabled}
                    >
                      {saving ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </form>
              </div>
            </aside>
          </div>
        );
      })()}

      {playbooksOpen && (
        <PlaybookManager
          playbooks={playbooks}
          onClose={() => setPlaybooksOpen(false)}
          onChanged={reloadPlaybooks}
        />
      )}

      {shareOpen && view !== null && (
        <ShareReportModal detail={view} onClose={() => setShareOpen(false)} />
      )}
    </div>
  );
}
