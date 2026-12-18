// What an indicator's output depends on in a chart payload. A live order-book frame makes a new payload with the same bars:
// only the indicators that read the book recompute for it, and none recompute when nothing they read changed.
import type { ChartPayload } from '../../shared/ipc';

/** The indicators that read the order book. */
export const BOOK_INDICATORS: ReadonlySet<string> = new Set(['bookPressure', 'bookWalls']);

export type IndicatorInputs = {
  bars: ChartPayload['bars']; flow: ChartPayload['flow']; orderflow: ChartPayload['orderflow']; book: ChartPayload['book'] | undefined;
  tf: ChartPayload['tf']; adjusted: boolean;
};

/** The parts of `payload` indicator `id` reads; the book only for the indicators that read it. */
export function indicatorInputs(id: string, payload: ChartPayload): IndicatorInputs {
  return {
    bars: payload.bars, flow: payload.flow, orderflow: payload.orderflow,
    book: BOOK_INDICATORS.has(id) ? payload.book : undefined, tf: payload.tf, adjusted: payload.adjusted,
  };
}

/** Whether two sets of inputs are the same objects, so an indicator computed from one can be kept for the other. */
export function sameInputs(a: IndicatorInputs, b: IndicatorInputs): boolean {
  return a.bars === b.bars && a.flow === b.flow && a.orderflow === b.orderflow && a.book === b.book && a.tf === b.tf
    && a.adjusted === b.adjusted;
}
