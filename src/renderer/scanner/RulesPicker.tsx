// The scanner's technical rules: a button in the filter bar that opens the rule builder in a popover, and a line of chips
// under the filters naming each rule in force. A chip's ✕ removes its rule; clicking the chip opens the builder.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Market } from '../../shared/markets';
import type { ScreenFilter } from '../../shared/screener';
import { useDismiss } from '../ChecklistPicker';
import { ChevronDownIcon, CloseIcon } from '../icons';
import { RuleList } from '../screener/RuleList';
import { ruleSummary } from '../screener/rules';

/** Wide enough for a crossover rule on one line. */
const POP_WIDTH = 700;
/** The popover's least distance from the window's edges. */
const EDGE = 16;

/** `market` is the scanner's: the rules read its stocks, so they take its labels and money unit. */
type PickerProps ={ rules: readonly ScreenFilter[]; market: Market; open: boolean; onOpenChange(open: boolean): void; onChange(rules: ScreenFilter[]): void };

export function RulesPicker({ rules, market, open, onOpenChange, onChange }: PickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  useDismiss(open, root, close);
  // The button may sit anywhere along a wrapping filter row, so the popover starts under it and moves left just enough to
  // stay inside the window (but never past its left edge).
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const box = root.current?.getBoundingClientRect();
    if (!open || !box) return;
    const width = Math.min(POP_WIDTH, window.innerWidth - 2 * EDGE);
    setShift(Math.max(EDGE - box.left, Math.min(0, window.innerWidth - EDGE - (box.left + width))));
  }, [open]);
  const label = rules.length === 0 ? 'Add rules' : rules.length === 1 ? '1 rule' : `${rules.length} rules`;
  return (
    <div className="picker" ref={root}>
      <button type="button" className={rules.length > 0 ? 'picker-btn rules-btn active' : 'picker-btn rules-btn'} aria-haspopup="true" aria-expanded={open}
        aria-label={`Technical rules: ${label}`} onClick={() => onOpenChange(!open)}>
        <span className="picker-label">{label}</span><ChevronDownIcon size={14} />
      </button>
      {open && (
        <div className="picker-pop" style={{ left: shift, width: POP_WIDTH }} role="group" aria-label="Technical rules">
          <div className="picker-head">
            <span>Every rule must pass · on the stock&apos;s daily data</span>
            <button type="button" className="link-btn" disabled={rules.length === 0} onClick={() => onChange([])}>Clear</button>
          </div>
          <RuleList rules={rules} market={market} onChange={onChange} emptyText="Add a rule to keep only hits whose stock passes it, e.g. Price above SMA 20." />
        </div>
      )}
    </div>
  );
}

/** The rules in force, one chip each, under the filters. Nothing when there are none. */
export function RuleChips({ rules, market, onEdit, onChange }: { rules: readonly ScreenFilter[]; market: Market; onEdit(): void; onChange(rules: ScreenFilter[]): void }) {
  if (rules.length === 0) return null;
  return (
    <div className="rule-chips" aria-label="Technical rules in force">
      <span className="field-label">Active rules</span>
      {rules.map((f, i) => {
        const text = ruleSummary(f, market);
        return (
          <span key={`${i}:${text}`} className="rule-chip">
            <button type="button" className="rule-chip-text" title="Edit the rules" onClick={onEdit}>{text}</button>
            <button type="button" className="rule-chip-x" aria-label={`Remove rule: ${text}`} title="Remove rule"
              onClick={() => onChange(rules.filter((_, j) => j !== i))}><CloseIcon size={12} /></button>
          </span>
        );
      })}
    </div>
  );
}
