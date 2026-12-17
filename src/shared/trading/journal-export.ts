// Pure Journal v2 exports: RFC-4180 trade CSV and deterministic Markdown reports.
// No DOM, no Electron, no SQLite, no wall clock (generatedAt is supplied by the caller).
import type { JournalBookDetail, JournalTradeRow } from './journal-types';
import type { JournalReportPreset } from './journal-v2-types';
import { buildLeakLedger } from './journal-insights';

const CSV_HEADER = [
  'Date',
  'Code',
  'Side',
  'Qty',
  'Entry',
  'Exit',
  'Gross PnL',
  'Fees',
  'Net PnL',
  'Return %',
  'R',
  'Holding days',
  'Exit reason',
  'Setup',
  'Thesis',
  'Notes',
  'Tags',
  'Mistakes',
  'Emotions',
  'Confidence',
  'Followed plan',
  'Process grade',
  'Review status',
];

/** Plain number formatting for CSV (no currency symbols, no locale separators). */
function plainNumber(n: number): string {
  return Object.is(n, -0) ? '0' : String(n);
}

function optionalNumber(n: number | null): string {
  return n === null ? '' : plainNumber(n);
}

/** RFC-4180 field escaping: wrap in quotes and double internal quotes when needed. */
function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Render closed trade rows as RFC-4180 CSV using CRLF line endings (including a trailing CRLF).
 * Numbers are plain (no currency symbols); tags/mistakes/emotions are joined with `; `;
 * followed plan is `Yes`/`No`/empty; null fields become empty cells.
 */
export function journalTradesCsv(rows: readonly JournalTradeRow[]): string {
  const lines: string[] = [CSV_HEADER.map(csvField).join(',')];

  for (const row of rows) {
    const meta = row.meta;
    const fields = [
      String(row.exitTime ?? row.entryTime),
      row.code,
      row.side,
      plainNumber(row.qty),
      plainNumber(row.avgEntry),
      optionalNumber(row.avgExit),
      plainNumber(row.grossPnl),
      plainNumber(row.fees),
      plainNumber(row.netPnl),
      plainNumber(row.returnPct),
      optionalNumber(row.rMultiple),
      optionalNumber(row.holdingDays),
      row.exitReason ?? '',
      meta.setup ?? '',
      meta.thesis,
      meta.notes,
      meta.tags.join('; '),
      meta.mistakes.join('; '),
      meta.emotions.join('; '),
      optionalNumber(meta.confidence),
      meta.followedPlan === null ? '' : meta.followedPlan ? 'Yes' : 'No',
      meta.processGrade ?? '',
      meta.reviewStatus,
    ];
    lines.push(fields.map(csvField).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

// --- Markdown report ------------------------------------------------------

function fixed2(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '—';
}

function formatPct(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${fixed2(value)}%`;
}

function formatNumber(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : fixed2(value);
}

function formatProfitFactor(value: number | null): string {
  if (value === null) return '—';
  if (!Number.isFinite(value)) return '∞';
  return fixed2(value);
}

function formatMoney(value: number, currency: string): string {
  return `${currency} ${fixed2(value)}`;
}

function formatOptionalMoney(value: number | null, currency: string): string {
  return value === null ? '—' : formatMoney(value, currency);
}

function formatBool(value: boolean | null): string {
  if (value === null) return '—';
  return value ? 'Yes' : 'No';
}

function formatList(values: readonly string[]): string {
  return values.length > 0 ? values.join(', ') : '—';
}

function formatOptionalText(value: string | null): string {
  if (value === null) return '—';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '—';
}

function formatBlockText(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return '—';
  return trimmed.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\n  ');
}

/** Escape a Markdown table cell: pipes are escaped and line breaks are collapsed. */
function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, ' ');
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.map(escapeCell).join(' | ')} |`;
}

function pushPublicTrade(lines: string[], trade: JournalTradeRow, index: number): void {
  lines.push(`### Trade ${index}`, '');
  lines.push(`- Side: ${trade.side}`);
  lines.push(`- Return: ${formatPct(trade.returnPct)}`);
  lines.push(`- R: ${formatNumber(trade.rMultiple)}`);
  lines.push(`- Holding days: ${trade.holdingDays === null ? '—' : plainNumber(trade.holdingDays)}`);
  lines.push(`- Exit reason: ${trade.exitReason ?? '—'}`);
  lines.push(`- Review status: ${trade.meta.reviewStatus}`);
}

function pushCoachTrade(lines: string[], trade: JournalTradeRow, index: number): void {
  const currency = trade.currency;
  lines.push(`### Trade ${index}`, '');
  lines.push(`- Date: ${trade.exitTime ?? trade.entryTime}`);
  lines.push(`- Code: ${trade.code}`);
  lines.push(`- Side: ${trade.side}`);
  lines.push(`- Qty: ${plainNumber(trade.qty)}`);
  lines.push(`- Avg entry: ${plainNumber(trade.avgEntry)}`);
  lines.push(
    `- Avg exit: ${trade.avgExit === null ? '—' : plainNumber(trade.avgExit)}`,
  );
  lines.push(`- Gross P&L: ${formatMoney(trade.grossPnl, currency)}`);
  lines.push(`- Fees: ${formatMoney(trade.fees, currency)}`);
  lines.push(`- Net P&L: ${formatMoney(trade.netPnl, currency)}`);
  lines.push(`- Return: ${formatPct(trade.returnPct)}`);
  lines.push(`- R: ${formatNumber(trade.rMultiple)}`);
  lines.push(`- Holding days: ${trade.holdingDays === null ? '—' : plainNumber(trade.holdingDays)}`);
  lines.push(`- Exit reason: ${trade.exitReason ?? '—'}`);
  lines.push(`- Setup: ${formatOptionalText(trade.meta.setup)}`);
  lines.push(`- Tags: ${formatList(trade.meta.tags)}`);
  lines.push(`- Mistakes: ${formatList(trade.meta.mistakes)}`);
  lines.push(`- Emotions: ${formatList(trade.meta.emotions)}`);
  lines.push(`- Confidence: ${trade.meta.confidence === null ? '—' : trade.meta.confidence}`);
  lines.push(`- Followed plan: ${formatBool(trade.meta.followedPlan)}`);
  lines.push(`- Process grade: ${trade.meta.processGrade ?? '—'}`);
  lines.push(`- Review status: ${trade.meta.reviewStatus}`);
  lines.push(`- Thesis: ${formatBlockText(trade.meta.thesis)}`);
  lines.push(`- Notes: ${formatBlockText(trade.meta.notes)}`);
}

function pushFullTrade(lines: string[], trade: JournalTradeRow, index: number): void {
  const currency = trade.currency;
  const meta = trade.meta;
  lines.push(`### Trade ${index} — ${trade.id}`, '');
  lines.push(`- Trade ID: ${trade.id}`);
  lines.push(`- Book ID: ${trade.bookId}`);
  lines.push(`- Currency: ${currency}`);
  lines.push(`- Date: ${trade.exitTime ?? trade.entryTime}`);
  lines.push(`- Entry time: ${trade.entryTime}`);
  lines.push(`- Exit time: ${trade.exitTime === null ? '—' : trade.exitTime}`);
  lines.push(`- Code: ${trade.code}`);
  lines.push(`- Side: ${trade.side}`);
  lines.push(`- Qty: ${plainNumber(trade.qty)}`);
  lines.push(`- Closed qty: ${plainNumber(trade.closedQty)}`);
  lines.push(`- Avg entry: ${plainNumber(trade.avgEntry)}`);
  lines.push(`- Avg exit: ${trade.avgExit === null ? '—' : plainNumber(trade.avgExit)}`);
  lines.push(`- Gross P&L: ${formatMoney(trade.grossPnl, currency)}`);
  lines.push(`- Fees: ${formatMoney(trade.fees, currency)}`);
  lines.push(`- Net P&L: ${formatMoney(trade.netPnl, currency)}`);
  lines.push(`- Return: ${formatPct(trade.returnPct)}`);
  lines.push(`- R: ${formatNumber(trade.rMultiple)}`);
  lines.push(`- Holding days: ${trade.holdingDays === null ? '—' : plainNumber(trade.holdingDays)}`);
  lines.push(`- MAE: ${formatOptionalMoney(trade.mae, currency)}`);
  lines.push(`- MFE: ${formatOptionalMoney(trade.mfe, currency)}`);
  lines.push(`- Exit reason: ${trade.exitReason ?? '—'}`);
  lines.push(`- Setup: ${formatOptionalText(meta.setup)}`);
  lines.push(`- Tags: ${formatList(meta.tags)}`);
  lines.push(`- Mistakes: ${formatList(meta.mistakes)}`);
  lines.push(`- Emotions: ${formatList(meta.emotions)}`);
  lines.push(`- Confidence: ${meta.confidence === null ? '—' : meta.confidence}`);
  lines.push(`- Followed plan: ${formatBool(meta.followedPlan)}`);
  lines.push(`- Process grade: ${meta.processGrade ?? '—'}`);
  lines.push(`- Review status: ${meta.reviewStatus}`);
  lines.push(`- Reviewed at: ${meta.reviewedAt === null ? '—' : plainNumber(meta.reviewedAt)}`);
  lines.push(`- Meta trade ID: ${meta.tradeId}`);
  lines.push(`- Meta book ID: ${meta.bookId}`);
  lines.push(`- Created at: ${plainNumber(meta.createdAt)}`);
  lines.push(`- Updated at: ${plainNumber(meta.updatedAt)}`);
  lines.push(`- Thesis: ${formatBlockText(meta.thesis)}`);
  lines.push(`- Notes: ${formatBlockText(meta.notes)}`);
}

/**
 * Build a deterministic Markdown journal report for a book detail payload.
 *
 * Presets:
 * - `public`: anonymous trade numbers; hides book name/id, currency, tickers/codes, absolute money
 *   values, notes/thesis and raw tags. KPIs are limited to count/rate/R/profit-factor/drawdown, and
 *   top leaks show label + trade count + win rate + average R only.
 * - `coach`: book name, currency, tickers, gross/net/fees, per-trade metadata (setup, tags,
 *   mistakes, emotions, thesis, notes); omits book id and raw trade ids (uses `Trade #`).
 * - `full`: book id/name and raw trade ids plus full trade and metadata fields.
 *
 * `generatedAt` is never read from the clock: the `Generated:` line is emitted only when the caller
 * supplies it. Every preset ends with the same non-advice disclaimer.
 */
export function buildJournalReport(
  detail: JournalBookDetail,
  preset: JournalReportPreset,
  generatedAt?: string,
): string {
  const { book, analytics } = detail;
  const { kpi } = analytics;
  const trades = analytics.trades;
  const currency = book.currency;
  const lines: string[] = [];

  // --- Header ---
  const title =
    preset === 'public'
      ? '# Trading Journal Report — Public'
      : preset === 'coach'
        ? `# ${book.name} — Coach Report`
        : `# ${book.name} — Full Journal Report`;
  lines.push(title, '');
  if (generatedAt !== undefined) {
    lines.push(`Generated: ${generatedAt}`, '');
  }
  lines.push(`As of: ${detail.asOfDate}`, '');

  // --- Book summary ---
  const tickers = [...new Set(trades.map(t => t.code))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (preset === 'coach') {
    lines.push('## Book', '');
    lines.push(`- Name: ${book.name}`);
    lines.push(`- Currency: ${currency}`);
    lines.push(`- Status: ${book.status}`);
    lines.push(`- Tickers: ${tickers.length > 0 ? tickers.join(', ') : '—'}`);
    lines.push('');
  } else if (preset === 'full') {
    lines.push('## Book', '');
    lines.push(`- Book ID: ${book.id}`);
    lines.push(`- Name: ${book.name}`);
    lines.push(`- Currency: ${currency}`);
    lines.push(`- Kind: ${book.kind}`);
    lines.push(`- Status: ${book.status}`);
    lines.push(`- Tickers: ${tickers.length > 0 ? tickers.join(', ') : '—'}`);
    lines.push(`- Board: ${book.board}`);
    lines.push(`- Settlement policy: ${book.settlementPolicy}`);
    lines.push(`- Fee schedule: ${book.feeScheduleLabel}`);
    lines.push(`- Rulebook version: ${book.rulebookVersion}`);
    lines.push(`- Created at: ${plainNumber(book.createdAt)}`);
    lines.push(`- All-time closed trades: ${book.tradeCount}`);
    lines.push(`- Open positions: ${book.openCount}`);
    lines.push(`- Realized P&L: ${formatMoney(book.realizedPnl, currency)}`);
    lines.push(`- Open P&L: ${formatMoney(book.openPnl, currency)}`);
    lines.push(`- Return: ${formatPct(book.returnPct)}`);
    lines.push('');
  }

  // --- KPI table ---
  lines.push('## Key Metrics', '');
  lines.push('| Metric | Value |', '| --- | --- |');
  if (preset !== 'public') {
    lines.push(tableRow(['Net P&L', formatMoney(kpi.netPnl, currency)]));
    lines.push(tableRow(['Gross P&L', formatMoney(kpi.grossPnl, currency)]));
    lines.push(tableRow(['Fees', formatMoney(kpi.fees, currency)]));
    lines.push(
      tableRow([
        'Expectancy / trade',
        kpi.expectancy === null ? '—' : formatMoney(kpi.expectancy, currency),
      ]),
    );
  }
  lines.push(tableRow(['Trades', String(kpi.tradeCount)]));
  lines.push(tableRow(['Win rate', formatPct(kpi.winRate)]));
  lines.push(tableRow(['Avg R', formatNumber(kpi.avgR)]));
  lines.push(tableRow(['Expectancy R', formatNumber(kpi.expectancyR)]));
  lines.push(tableRow(['Profit factor', formatProfitFactor(kpi.profitFactor)]));
  lines.push(tableRow(['Max drawdown %', `${fixed2(kpi.maxDrawdownPct)}%`]));
  lines.push('');

  // --- Top leaks ---
  const leaks = buildLeakLedger(trades).slice(0, 5);
  lines.push('## Top Leaks', '');
  if (leaks.length === 0) {
    lines.push('No mistakes tagged on closed trades.', '');
  } else if (preset === 'public') {
    lines.push(
      tableRow(['Mistake', 'Trades', 'Win rate', 'Avg R']),
      tableRow(['---', '---', '---', '---']),
    );
    for (const leak of leaks) {
      lines.push(
        tableRow([leak.label, String(leak.trades), formatPct(leak.winRate), formatNumber(leak.avgR)]),
      );
    }
    lines.push('');
  } else {
    lines.push(
      tableRow(['Mistake', 'Trades', 'Net P&L', 'Win rate', 'Avg R', 'Impact']),
      tableRow(['---', '---', '---', '---', '---', '---']),
    );
    for (const leak of leaks) {
      lines.push(
        tableRow([
          leak.label,
          String(leak.trades),
          formatMoney(leak.netPnl, currency),
          formatPct(leak.winRate),
          formatNumber(leak.avgR),
          formatMoney(leak.impact, currency),
        ]),
      );
    }
    lines.push('');
  }

  // --- Trades ---
  lines.push('## Trades', '');
  if (trades.length === 0) {
    lines.push('No closed trades.', '');
  } else {
    trades.forEach((trade, i) => {
      const n = i + 1;
      if (preset === 'public') pushPublicTrade(lines, trade, n);
      else if (preset === 'coach') pushCoachTrade(lines, trade, n);
      else pushFullTrade(lines, trade, n);
      lines.push('');
    });
  }

  lines.push('This is a personal trading journal export, not investment advice.');
  return lines.join('\n');
}
