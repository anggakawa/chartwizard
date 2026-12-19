// The drawing toolbar on the left of the chart, as on TradingView: the cursor, one button a group of drawing tools showing the
// tool last used there (the rest in a flyout from the arrow at its edge), then magnet, hide and remove-all.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ChannelIcon, CursorIcon, EyeIcon, EyeOffIcon, FibExtIcon, FibIcon, HLineIcon, HRayIcon, LongPosIcon, MagnetIcon, RayIcon, RectIcon, RulerIcon,
  ShortPosIcon, SmcZoneIcon, TrashIcon, TrendLineIcon,
} from '../icons';
import { readStorage, writeStorage } from '../storage';
import { DRAW_GROUPS, groupTools, parseGroupMemory, rememberTool, shownTool, type GroupMemory, type ToolGroup } from './draw-groups';
import { toolDef, type ToolId } from './drawings';
import { SHORTCUTS } from './keymap';

type Props = {
  tool: ToolId | null; onTool(t: ToolId | null): void;
  magnet: boolean; onMagnet(): void; hidden: boolean; onHidden(): void; count: number; onClear(): void;
};

const ICONS: Record<ToolId, typeof CursorIcon> = {
  trend: TrendLineIcon, ray: RayIcon, channel: ChannelIcon, hline: HLineIcon, hray: HRayIcon, fib: FibIcon, fibext: FibExtIcon,
  rect: RectIcon, smc: SmcZoneIcon, range: RulerIcon, longpos: LongPosIcon, shortpos: ShortPosIcon,
};
const MEMORY_KEY = 'idx-chart.draw-group-tools';
const hintOf = (id: ToolId): string | undefined => SHORTCUTS.find(s => s.id === `tool:${id}`)?.hint;

function readMemory(): GroupMemory {
  try {
    return parseGroupMemory(JSON.parse(readStorage(MEMORY_KEY) ?? 'null'));
  } catch {
    return {};
  }
}

/** The open flyout: its group, and where it sits, beside the rail at its button's height (fixed, so the rail's scroll box does not clip it). */
type Flyout = { group: ToolGroup; top: number; left: number };

export function DrawingToolbar({ tool, onTool, magnet, onMagnet, hidden, onHidden, count, onClear }: Props) {
  const [memory, setMemory] = useState<GroupMemory>(readMemory);
  // A tool picked any way (button, flyout, shortcut, palette) becomes its group's button.
  useEffect(() => setMemory(m => rememberTool(m, tool)), [tool]);
  useEffect(() => writeStorage(MEMORY_KEY, JSON.stringify(memory)), [memory]);

  const [flyout, setFlyout] = useState<Flyout | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (flyout === null) return;
    menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"], [role="menuitemradio"]')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFlyout(null); };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !(t instanceof Element && t.closest('.draw-more'))) setFlyout(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    const onResize = () => setFlyout(null);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
    };
  }, [flyout]);

  function toggleFlyout(group: ToolGroup, anchor: HTMLElement) {
    if (flyout?.group === group) { setFlyout(null); return; }
    const a = anchor.getBoundingClientRect();
    const rail = railRef.current?.getBoundingClientRect();
    const itemCount = groupTools(group).length;
    const estHeight = itemCount * 34 + 14;
    const top = Math.max(8, Math.min(a.top, window.innerHeight - estHeight - 8));
    setFlyout({ group, top, left: (rail?.right ?? a.right) + 6 });
  }

  /** Up and down move through the flyout's items, wrapping round. */
  function onMenuKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }

  return (
    <div ref={railRef} className="draw-toolbar" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical" data-testid="draw-toolbar">
      <button type="button" aria-pressed={tool === null} title="Cursor (Esc)" aria-label="Cursor" onClick={() => onTool(null)}>
        <CursorIcon size={18} />
      </button>
      <div className="draw-group">
        {DRAW_GROUPS.map(g => {
          const id = shownTool(g.id, memory, tool);
          const def = toolDef(id);
          const Icon = ICONS[id];
          const hint = hintOf(id);
          const open = flyout?.group === g.id;
          return (
            <div key={g.id} className={`draw-split${open ? ' is-open' : ''}`}>
              <button type="button" aria-pressed={tool === id} title={hint ? `${def.name} (${hint})` : def.name} aria-label={def.name}
                onClick={() => onTool(tool === id ? null : id)}><Icon size={18} /></button>
              <button type="button" className="draw-more" aria-label={`${g.label} tools`} title={`${g.label} tools`}
                aria-haspopup="menu" aria-expanded={open} onClick={e => toggleFlyout(g.id, e.currentTarget)} />
            </div>
          );
        })}
      </div>
      <div className="draw-group">
        <button type="button" aria-pressed={magnet} title="Magnet: snap points to a nearby open, high, low or close" aria-label="Magnet"
          onClick={onMagnet}><MagnetIcon size={18} /></button>
        <button type="button" aria-pressed={hidden} title={hidden ? 'Show drawings' : 'Hide drawings'} aria-label={hidden ? 'Show drawings' : 'Hide drawings'}
          onClick={onHidden}>{hidden ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}</button>
        <button type="button" disabled={count === 0} title="Remove all drawings on this chart" aria-label="Remove all drawings" onClick={onClear}>
          <TrashIcon size={18} />
        </button>
      </div>
      {flyout !== null && createPortal(
        <div ref={menuRef} className="draw-flyout" role="menu" data-testid="draw-flyout"
          aria-label={DRAW_GROUPS.find(g => g.id === flyout.group)?.label} style={{ top: flyout.top, left: flyout.left }} onKeyDown={onMenuKey}>
          {groupTools(flyout.group).map(t => {
            const Icon = ICONS[t.id];
            const hint = hintOf(t.id);
            return (
              <button key={t.id} type="button" role="menuitemradio" aria-checked={tool === t.id}
                onClick={() => { onTool(t.id); setFlyout(null); }}>
                <Icon size={18} /><span className="draw-flyout-name">{t.name}</span>{hint && <kbd>{hint}</kbd>}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
