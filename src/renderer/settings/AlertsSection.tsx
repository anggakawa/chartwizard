// Settings → Price alerts: the user's alerts and those an AI agent added, waiting first, with a form to add one.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PriceAlert } from '../../shared/alerts';
import { api } from '../api';
import { errorText } from '../format';

const TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function alertText(a: PriceAlert): string {
  const what = `${a.code} ${a.when} ${a.price}`;
  return a.fired === null ? what : `${what}: reached ${a.fired.price}, ${TIME.format(a.fired.at)}`;
}

/** The list itself; stateless so it renders the same under a test. */
export function AlertList({ alerts, onDelete }: { alerts: PriceAlert[]; onDelete(id: string): void }) {
  if (alerts.length === 0) return <p className="settings-note">No alerts yet.</p>;
  const ordered = [...alerts].sort((a, b) => Number(a.fired !== null) - Number(b.fired !== null) || b.createdAt - a.createdAt);
  return ordered.map(a => (
    <div key={a.id} className="settings-row" data-testid="price-alert">
      <span className={a.fired === null ? undefined : 'settings-note'}>{alertText(a)}{a.note !== '' && ` (${a.note})`}</span>
      <button type="button" aria-label={`Delete the alert ${a.code} ${a.when} ${a.price}`} onClick={() => onDelete(a.id)}>Delete</button>
    </div>
  ));
}

export function AlertsSection() {
  const [alerts, setAlerts] = useState<PriceAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [when, setWhen] = useState<PriceAlert['when']>('above');
  const [price, setPrice] = useState('');

  const take = useCallback((p: Promise<PriceAlert[]>) => p.then(
    list => { setAlerts(list); setError(null); return true; },
    e => { setError(errorText(e)); return false; },
  ), []);
  useEffect(() => {
    void take(api.listPriceAlerts());
    return api.onOutsideChange(what => { if (what === 'alerts') void take(api.listPriceAlerts()); });
  }, [take]);

  function add(e: FormEvent) {
    e.preventDefault();
    void take(api.createPriceAlert({ code: code.trim().toUpperCase(), when, price: Number(price) })).then(ok => {
      if (ok) { setCode(''); setPrice(''); }
    });
  }

  return (
    <section className="settings-section">
      <h2>Price alerts</h2>
      <p className="settings-note">An alert shows one notification when the price is reached: at once with live prices, otherwise after the next sync. Chartwizard must be open.</p>
      <form className="settings-row" onSubmit={add}>
        <input type="text" aria-label="Ticker code" placeholder="BBCA" value={code} onChange={e => setCode(e.target.value)} required />
        <select aria-label="Direction" value={when} onChange={e => setWhen(e.target.value as PriceAlert['when'])}>
          <option value="above">rises to</option>
          <option value="below">falls to</option>
        </select>
        <input type="number" aria-label="Price" min="0" step="any" placeholder="Price" value={price} onChange={e => setPrice(e.target.value)} required />
        <button type="submit">Add alert</button>
      </form>
      {alerts !== null && <AlertList alerts={alerts} onDelete={id => { void take(api.deletePriceAlert(id)); }} />}
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}
