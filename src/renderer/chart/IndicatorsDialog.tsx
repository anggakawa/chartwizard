// The Indicators dialog, as on TradingView: search, categories on the left, the catalogue on the right. A click adds the
// indicator to the chart and leaves the dialog open, so several can be added in a row.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CloseIcon, PlusIcon, SearchIcon } from '../icons';
import { addonIndicatorsVersion, CATEGORIES, searchIndicators, subscribeAddonIndicators, type IndicatorCategory, type Placement } from './indicators';

type Props = { counts: ReadonlyMap<string, number>; onAdd(id: string): void; onClose(): void };

const PLACEMENT_TAG: Record<Placement, string> = { price: 'On price', volume: 'On volume', pane: 'New pane' };

export function IndicatorsDialog({ counts, onAdd, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IndicatorCategory | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const addonRev = useSyncExternalStore(subscribeAddonIndicators, addonIndicatorsVersion);
  const list = useMemo(() => searchIndicators(query, category), [query, category, addonRev]);

  useEffect(() => {
    searchRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal indicators-dialog" role="dialog" aria-modal="true" aria-labelledby="indicators-title" data-testid="indicators-dialog">
        <div className="modal-head">
          <h2 id="indicators-title">Indicators</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="modal-search">
          <SearchIcon />
          <input ref={searchRef} type="search" placeholder="Search" aria-label="Search indicators" value={query} spellCheck={false}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && list.length > 0) onAdd(list[0].id); }} />
        </div>
        <div className="indicators-body">
          <nav className="indicators-nav" aria-label="Categories">
            <span className="nav-heading">Built-in</span>
            {[null, ...CATEGORIES].map(c => (
              <button key={c ?? 'all'} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}>{c ?? 'All indicators'}</button>
            ))}
          </nav>
          <div className="indicators-list">
            <div className="indicators-cols"><span>Name</span><span>Drawn</span></div>
            <ul>
              {list.map(d => {
                const n = counts.get(d.id) ?? 0;
                return (
                  <li key={d.id}>
                    <button type="button" className="indicator-row" onClick={() => onAdd(d.id)} title={`Add ${d.name} to the chart`}>
                      <span className="indicator-text">
                        <span className="indicator-name">
                          {d.name}
                          {n > 0 && <span className="on-chart">{n > 1 ? `${n} on chart` : 'on chart'}</span>}
                        </span>
                        <span className="indicator-desc">{d.description}</span>
                      </span>
                      <span className="indicator-tag">{PLACEMENT_TAG[d.placement]}</span>
                      <span className="indicator-add"><PlusIcon size={15} /></span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {list.length === 0 && <p className="panel-empty">No indicator matches “{query}”.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
