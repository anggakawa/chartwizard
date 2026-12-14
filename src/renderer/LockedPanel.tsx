// What a Pro-only tab shows to a free user instead of the tab itself.
import { LockIcon } from './icons';

type Props = { title: string; text: string; onUnlock(): void };

export function LockedPanel({ title, text, onUnlock }: Props) {
  return (
    <div className="locked-panel" data-testid="locked-panel">
      <span className="locked-icon"><LockIcon size={28} /></span>
      <h2>{title}</h2>
      <p>{text}</p>
      <button type="button" className="btn btn-primary" onClick={onUnlock}>Unlock Pro</button>
    </div>
  );
}
