// The rule builder the Screener editor and the Scanner's filters share: one row per rule, Basic (`metric op value`) or
// Ratio vs Ratio (`metric op factor × metric`), with a "within N days" box on a crossover, and the two add buttons.
import { useState, useSyncExternalStore } from 'react';
import type { Market } from '../../shared/markets';
import { isCrossOp, isRatioRule, type MetricKey, type RuleOp, type ScreenFilter } from '../../shared/screener';
import { PlusIcon, TrashIcon } from '../icons';
import { filterUnit, fromInput, metricMeta, metricOptions, screenerMetricsVersion, subscribeScreenerMetrics, toInput } from './metrics-meta';
import { newBasicRule, newRatioRule, OP_LABELS, opsFor, otherChoices, parseDays, parseFactor, withMetric, withOp, withOther } from './rules';
import './rule-list.css';

/**
 * A text box that keeps what was typed (maybe half a number) and reports only what `parse` accepts. When `value` changes
 * from outside (a row above was removed and this row's state now belongs to another rule) and the text does not read as
 * it, the box shows the new value.
 */
function NumberBox({ value, show, parse, label, className, onValue }: {
  value: number; show(v: number): string; parse(text: string): number | null; label: string; className?: string; onValue(v: number): void;
}) {
  const [text, setText] = useState(() => show(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (parse(text) !== value) setText(show(value));
  }
  return (
    <input type="text" inputMode="decimal" className={className} aria-label={label} aria-invalid={parse(text) === null} value={text}
      onChange={e => {
        setText(e.target.value);
        const v = parse(e.target.value);
        if (v !== null) onValue(v);
      }} />
  );
}

function MetricSelect({ value, keys, market, label, onChange }: {
  value: MetricKey; keys?: readonly MetricKey[]; market: Market; label: string; onChange(k: MetricKey): void;
}) {
  useSyncExternalStore(subscribeScreenerMetrics, screenerMetricsVersion);
  const meta = metricMeta(market);
  return (
    <select value={value} aria-label={label} onChange={e => onChange(e.target.value as MetricKey)}>
      {metricOptions(market).map(o => {
        const shown = keys === undefined ? o.keys : o.keys.filter(k => keys.includes(k));
        return shown.length === 0 ? null : (
          <optgroup key={o.group} label={o.group}>
            {shown.map(k => <option key={k} value={k} title={meta[k]?.help}>{meta[k]?.label ?? k}</option>)}
          </optgroup>
        );
      })}
    </select>
  );
}

function RuleRow({ f, market, onChange, onRemove }: { f: ScreenFilter; market: Market; onChange(f: ScreenFilter): void; onRemove(): void }) {
  const unit = filterUnit(f.metric, market);
  return (
    <div className="sf-row">
      <MetricSelect value={f.metric} market={market} label="Metric" onChange={k => onChange(withMetric(f, k, market))} />
      <select className="sf-op" value={f.op} aria-label="Comparison" onChange={e => onChange(withOp(f, e.target.value as RuleOp))}>
        {opsFor(f).map(op => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
      </select>
      {isRatioRule(f) ? (
        <>
          <NumberBox className="sf-factor" value={f.factor} show={String} parse={parseFactor} label="Factor" onValue={factor => onChange({ ...f, factor })} />
          <span className="sf-times" aria-hidden="true">×</span>
          <MetricSelect value={f.other} keys={otherChoices(f.metric, market)} market={market} label="Compare with" onChange={k => onChange(withOther(f, k))} />
        </>
      ) : (
        <span className="input-affix">
          <NumberBox value={f.value} show={v => toInput(f.metric, v, market)} parse={t => fromInput(f.metric, t, market)} label="Value" onValue={value => onChange({ ...f, value })} />
          {unit !== '' && <span>{unit}</span>}
        </span>
      )}
      {isCrossOp(f.op) && (
        <span className="sf-days">
          within
          <NumberBox value={f.days ?? 1} show={String} parse={parseDays} label="Days" onValue={days => onChange({ ...f, days })} />
          {f.days === 1 || f.days === undefined ? 'day' : 'days'}
        </span>
      )}
      <button type="button" className="icon-btn" aria-label="Remove rule" title="Remove rule" onClick={onRemove}><TrashIcon size={15} /></button>
    </div>
  );
}

/** The rules of a screen over `market`'s rows (IDX when not given): its metrics, its benchmark's labels, its money unit. */
export function RuleList({ rules, market = 'IDX', onChange, emptyText }: {
  rules: readonly ScreenFilter[]; market?: Market; onChange(rules: ScreenFilter[]): void; emptyText: string;
}) {
  return (
    <div className="sf-rules">
      <div className="sf-list">
        {rules.map((f, i) => (
          // A row whose shape, metric or market (its money unit) changes starts afresh, so its boxes show the new rule's numbers.
          <RuleRow key={`${i}:${isRatioRule(f) ? 'r' : 'b'}:${f.metric}:${market}`} f={f} market={market}
            onChange={nf => onChange(rules.map((x, j) => (j === i ? nf : x)))}
            onRemove={() => onChange(rules.filter((_, j) => j !== i))} />
        ))}
        {rules.length === 0 && <p className="sf-empty">{emptyText}</p>}
      </div>
      <div className="sf-add-row">
        <button type="button" className="sf-add" onClick={() => onChange([...rules, newBasicRule()])}><PlusIcon size={14} />Add Basic Rule</button>
        <button type="button" className="sf-add" onClick={() => onChange([...rules, newRatioRule()])}><PlusIcon size={14} />Add Ratio vs Ratio</button>
      </div>
    </div>
  );
}
