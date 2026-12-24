import type { PaperOrder } from '../../shared/paper';
import { fmtPrice } from '../format';

/** What a waiting order still needs, and when it ends, as its card says it; empty for a plain order. */
export function orderPlanText(o: PaperOrder, date: (t: number) => string): string {
  const parts: string[] = [];
  if (o.armedAt !== undefined) parts.push(`Condition met ${date(o.armedAt)}`);
  else if (o.trigger?.kind === 'reversal-up') parts.push('Waits for a reversal candle');
  else if (o.trigger !== undefined) parts.push(`Waits for a close ${o.trigger.kind === 'close-above' ? 'above' : 'below'} ${fmtPrice(o.trigger.price)}`);
  if (o.cancelIfCloseBelow !== undefined) parts.push(`cancels on a close below ${fmtPrice(o.cancelIfCloseBelow)}`);
  if (o.expiresOn !== undefined) parts.push(`until ${date(o.expiresOn)}`);
  if (o.stopToEntry) parts.push('stop moves to entry after the first target');
  return parts.join(' · ');
}
