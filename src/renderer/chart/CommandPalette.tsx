// Global Ctrl+K Command Palette: jump to any symbol, timeframe, chart type, indicator, drawing tool, or chart action.
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CloseIcon, SearchIcon } from '../icons';
import { filterCommands, type CommandItem } from './keymap';

type Props = {
  items: readonly CommandItem[];
  onClose(): void;
};

export function CommandPalette({ items, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const shown = useMemo(() => filterCommands(query, items, 28), [query, items]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function execute(item: CommandItem | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (shown.length > 0) setSelected(i => (i + 1) % shown.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length > 0) setSelected(i => (i - 1 + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(shown[selected]);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal cmd-palette" role="dialog" aria-modal="true" aria-label="Command palette" data-testid="command-palette">
        <div className="cmd-search">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            type="search"
            placeholder="Jump to ticker, timeframe, indicator, tool, or action…"
            aria-label="Command palette search"
            value={query}
            spellCheck={false}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="icon-btn" aria-label="Close command palette" onClick={onClose}>
            <CloseIcon size={15} />
          </button>
        </div>
        <ul className="cmd-list" ref={listRef} role="listbox">
          {shown.map((item, idx) => {
            const showHeading = idx === 0 || shown[idx - 1].group !== item.group;
            return (
              <Fragment key={item.id}>
                {showHeading && <li className="cmd-section" role="presentation">{item.group}</li>}
                <li role="option" aria-selected={idx === selected}>
                  <button
                    type="button"
                    className={idx === selected ? 'cmd-row is-selected' : 'cmd-row'}
                    onMouseEnter={() => setSelected(idx)}
                    onClick={() => execute(item)}
                  >
                    <span className="cmd-label">{item.label}</span>
                    {item.detail && <span className="cmd-detail">{item.detail}</span>}
                    {item.shortcut && <kbd className="cmd-kbd">{item.shortcut}</kbd>}
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ul>
        {shown.length === 0 && <p className="panel-empty">No commands match “{query}”.</p>}
        <div className="cmd-foot">
          <span><kbd>↑↓</kbd> Navigate</span>
          <span><kbd>Enter</kbd> Run</span>
          <span><kbd>Esc</kbd> Close</span>
        </div>
      </div>
    </div>
  );
}
