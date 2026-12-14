// A button that opens a grouped checklist popover; it closes on an outside click or Escape. The scanner's pattern filter and
// the screener's column picker use it.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDownIcon } from './icons';

export type ChecklistGroup = { title: string; items: { value: string; label: string; title?: string }[] };

type Props = {
  label: string;
  /** The button's accessible name and the popover's. */
  ariaLabel: string;
  /** Highlights the button, e.g. while it narrows what is shown. */
  active?: boolean;
  icon?: ReactNode;
  groups: ChecklistGroup[];
  checked: readonly string[];
  onToggle(value: string): void;
  /** The popover's first line: a hint or a count, and an action such as Clear. */
  head: ReactNode;
  /** Which edge of the button the popover lines up with. */
  align?: 'left' | 'right';
  className?: string;
};

/** While `open`, a mouse press outside `root` or Escape calls `close`. The checklist and the scanner's rules popover use it. */
export function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open, root, close]);
}

export function ChecklistPicker({ label, ariaLabel, active = false, icon, groups, checked, onToggle, head, align = 'left', className }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, root, close);

  return (
    <div className={className ? `picker ${className}` : 'picker'} ref={root}>
      <button type="button" className={active ? 'picker-btn active' : 'picker-btn'} aria-haspopup="true" aria-expanded={open}
        aria-label={`${ariaLabel}: ${label}`} onClick={() => setOpen(o => !o)}>
        {icon}<span className="picker-label">{label}</span><ChevronDownIcon size={14} />
      </button>
      {open && (
        <div className={align === 'right' ? 'picker-pop right' : 'picker-pop'} role="group" aria-label={ariaLabel}>
          <div className="picker-head">{head}</div>
          <div className="picker-groups">
            {groups.map(g => (
              <div key={g.title} className="picker-group">
                <div className="picker-kind">{g.title}</div>
                {g.items.map(it => (
                  <label key={it.value} className="picker-opt" title={it.title}>
                    <input type="checkbox" checked={checked.includes(it.value)} onChange={() => onToggle(it.value)} />
                    {it.label}
                  </label>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
