/** Stored code of the IHSG composite index (sent to EODHD as is, without the `.JK` suffix). */
export const INDEX_CODE = 'JKSE.INDX';

export type SymbolInfo = { code: string; name: string; type: string; isin: string | null };

/** One daily bar as the provider returns it. `date` is a `yyyymmdd` integer. */
export type RawBar = {
  code: string;
  date: number;
  open: number;
  high: number;
  low: number;
  close: number;
  adjClose: number;
  volume: number;
};

export type StoredBar = RawBar & { suspect: boolean };

export type CorpAction = { code: string; date: number; type: 'split' | 'dividend'; value: string };
