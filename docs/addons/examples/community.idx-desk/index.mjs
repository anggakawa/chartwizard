// Runtime entry for Trade Desk & Ticker Notes (`community.idx-desk`).
// Persists notes and recent focus trail inside `ctx.dataDir` (isolated per-add-on storage).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHECKLISTS = {
  swing: [
    'Higher-timeframe trend aligned',
    'Clear support / invalidation defined',
    'Risk-to-reward at least 2.0R',
    'Average daily liquidity passes floor',
  ],
  breakout: [
    'Tight base / volatility contraction visible',
    'Breakout volume ≥ 1.5× 20D average',
    'No major resistance immediately overhead',
    'Stop placed cleanly below pivot low',
  ],
  scalp: [
    'Active intraday catalyst or tape imbalance',
    'Tight bid-ask spread & strong orderbook depth',
    'Hard stop & partial profit levels planned',
  ],
};

function cleanCode(raw) {
  return String(raw ?? '').trim().toUpperCase().slice(0, 24);
}

export async function activate(ctx) {
  mkdirSync(ctx.dataDir, { recursive: true });
  const statePath = join(ctx.dataDir, 'desk-state.json');

  function loadState() {
    try {
      if (!existsSync(statePath)) return { notes: {}, checks: {}, recent: [] };
      const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
      return {
        notes: parsed && typeof parsed.notes === 'object' && parsed.notes ? parsed.notes : {},
        checks: parsed && typeof parsed.checks === 'object' && parsed.checks ? parsed.checks : {},
        recent: Array.isArray(parsed?.recent) ? parsed.recent.slice(0, 12) : [],
      };
    } catch {
      return { notes: {}, checks: {}, recent: [] };
    }
  }

  function saveState(state) {
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  }

  function readConfig() {
    const riskRaw = Number(ctx.settings.get('defaultRiskPct') ?? 1.5);
    const defaultRiskPct = Number.isFinite(riskRaw) && riskRaw > 0 && riskRaw <= 10 ? riskRaw : 1.5;
    const styleRaw = ctx.settings.get('checklistStyle') ?? 'swing';
    const checklistStyle = Object.prototype.hasOwnProperty.call(CHECKLISTS, styleRaw) ? styleRaw : 'swing';
    const trackRaw = ctx.settings.get('trackFocusHistory');
    const trackFocusHistory = trackRaw === null ? true : trackRaw !== 'false';
    return { defaultRiskPct, checklistStyle, checklistItems: CHECKLISTS[checklistStyle], trackFocusHistory };
  }

  const actions = {
    async getTickerState(args) {
      const code = cleanCode(args?.code);
      const state = loadState();
      const cfg = readConfig();
      return {
        code,
        note: code ? (state.notes[code] ?? '') : '',
        checked: code && Array.isArray(state.checks[code]) ? state.checks[code] : [],
        recent: state.recent,
        config: cfg,
      };
    },

    async saveNote(args) {
      const code = cleanCode(args?.code);
      if (!code) throw new Error('Ticker code is required');
      const note = String(args?.note ?? '').slice(0, 4000);
      const state = loadState();
      if (note.trim() === '') delete state.notes[code];
      else state.notes[code] = note;
      saveState(state);
      return { ok: true, code, savedLength: note.length };
    },

    async saveChecks(args) {
      const code = cleanCode(args?.code);
      if (!code) throw new Error('Ticker code is required');
      const checked = Array.isArray(args?.checked) ? args.checked.map(Boolean).slice(0, 16) : [];
      const state = loadState();
      state.checks[code] = checked;
      saveState(state);
      return { ok: true, code, checked };
    },

    async getSummary() {
      const state = loadState();
      const notedTickers = Object.keys(state.notes).sort();
      return {
        notedCount: notedTickers.length,
        notedTickers,
        recent: state.recent,
        config: readConfig(),
      };
    },
  };

  return {
    getStatus() {
      const state = loadState();
      const count = Object.keys(state.notes).length;
      return {
        ready: true,
        headline: count === 0 ? 'Ready · no notes saved yet' : `${count} ticker note${count === 1 ? '' : 's'} saved`,
      };
    },

    async onEvent(event) {
      if (event.kind !== 'ticker:focus') return;
      const cfg = readConfig();
      if (!cfg.trackFocusHistory) return;
      const code = cleanCode(event.payload?.code);
      if (!code) return;
      const state = loadState();
      state.recent = [code, ...state.recent.filter(c => c !== code)].slice(0, 12);
      saveState(state);
    },

    actions,

    async callMcpTool(toolName, args) {
      if (toolName === 'get_ticker_notes') {
        const state = loadState();
        const code = cleanCode(args?.code);
        if (code) {
          return {
            text: JSON.stringify({
              code,
              note: state.notes[code] ?? null,
              checked: state.checks[code] ?? [],
            }, null, 2),
          };
        }
        return {
          text: JSON.stringify({
            notedTickers: Object.keys(state.notes).sort(),
            notes: state.notes,
            recent: state.recent,
          }, null, 2),
        };
      }
      if (toolName === 'save_ticker_note') {
        const res = await actions.saveNote(args);
        return { text: JSON.stringify(res) };
      }
      throw new Error(`Unknown MCP tool: ${toolName}`);
    },

    deactivate() {},
  };
}

export default { activate };
