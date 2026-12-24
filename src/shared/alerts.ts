// Price alerts: one price on one ticker, fired once.
export type PriceAlert = {
  id: string;
  code: string;
  when: 'above' | 'below';
  price: number;
  note: string;
  /** Unix ms. */
  createdAt: number;
  /** Set once it fired: when, and the price that did it. */
  fired: { at: number; price: number } | null;
};

export type PriceAlertRequest = { code: string; when: 'above' | 'below'; price: number; note?: string };

export const reached = (a: Pick<PriceAlert, 'when' | 'price'>, price: number): boolean =>
  (a.when === 'above' ? price >= a.price : price <= a.price);
