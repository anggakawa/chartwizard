// The Backtest tab's segmented control.

/** A labelled group of buttons of which one is pressed. `testId` goes on the group. */
export function Seg<T extends string | number>({ title, all, value, label, onPick, testId }: {
  title: string; all: readonly T[]; value: T; label(v: T): string; onPick(v: T): void; testId?: string;
}) {
  return (
    <div className="filter-group">
      <span className="field-label">{title}</span>
      <div className="seg" role="group" aria-label={title} data-testid={testId}>
        {all.map(v => <button key={v} type="button" aria-pressed={value === v} onClick={() => onPick(v)}>{label(v)}</button>)}
      </div>
    </div>
  );
}
