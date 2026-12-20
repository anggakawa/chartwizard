// The data-source notice the user agrees to before Chartwizard downloads from a provider. Pure: main stores the agreement,
// the window shows the text.
import { providerInfo, type ProviderId } from './providers';

/** Raise it when the wording changes in substance: every provider then asks for the agreement again. */
export const DATA_NOTICE_VERSION = '1';

export const DATA_NOTICE_TITLE = 'Where your market data comes from';

/** The notice's paragraphs for `id`, in order. */
export function dataNoticeParagraphs(id: ProviderId): string[] {
  const { name } = providerInfo(id);
  if (id === 'crypto') {
    return [
      'Chartwizard downloads crypto prices, trades and order books from the public market-data endpoints of Binance and OKX straight '
        + 'to this PC, on your behalf, and stays connected while a crypto chart is open or a coin is on your watchlist. No account or API key is needed, and you are responsible for using that data within their terms.',
      'Chartwizard does not sell or resell market data, and is not affiliated with, endorsed by or sponsored by Binance or OKX.',
      "A Pro licence pays for Chartwizard's analysis features. It does not buy, include or guarantee any market data.",
    ];
  }
  const lines = [
    `Chartwizard downloads market data from ${name} straight to this PC, on your behalf, under your own agreement with ${name}. `
      + `You are responsible for using that data within ${name}'s terms.`,
    'Chartwizard does not sell or resell market data, and is not affiliated with, endorsed by or sponsored by Yahoo or EODHD.',
    "A Pro licence pays for Chartwizard's analysis features. It does not buy, include or guarantee any market data.",
  ];
  if (id === 'yahoo') {
    lines.splice(1, 0, 'Yahoo Finance is experimental in Chartwizard: an unofficial, free source with no API agreement behind it. '
      + 'It can change, break or stop working at any time, without notice.');
  }
  return lines;
}

/** The banner and sync-outcome text while the active provider's notice is not agreed to. */
export const noticeText = (providerName: string): string => `Agree to the ${providerName} data notice in Settings to download data.`;

/** Raise it when the Arthara wording changes in substance: everyone is then asked again. */
export const ARTHARA_NOTICE_VERSION = '1';

export const ARTHARA_NOTICE_TITLE = 'Where Arthara data comes from';

/** The Arthara notice's paragraphs, in order. */
export function artharaNoticeParagraphs(): string[] {
  return [
    'Chartwizard downloads broker summary, foreign flow and calendar data from Arthara straight to this PC, with your own '
      + "API key, under your own agreement with Arthara. You are responsible for using that data within Arthara's terms and "
      + "your plan's licence.",
    "Every download spends your Arthara plan's request budget. Settings shows what is left and how much each choice costs.",
    'Chartwizard does not sell or resell market data, and is not affiliated with, endorsed by or sponsored by Arthara.',
  ];
}

/** Raise it when the Invezgo wording changes in substance: everyone is then asked again. */
export const INVEZGO_NOTICE_VERSION = '1';

export const INVEZGO_NOTICE_TITLE = 'Where Invezgo data comes from';

/** The Invezgo notice's paragraphs, in order. */
export function invezgoNoticeParagraphs(): string[] {
  return [
    'Chartwizard downloads broker summary and foreign flow from Invezgo straight to this PC, with your own API key, under your '
      + "own subscription with Invezgo. The data is for your own use: Invezgo's terms do not let you redistribute or resell it.",
    "Every download is charged against your Invezgo plan's monthly quota. Settings shows what is left and how much each choice costs.",
    'Chartwizard stores what it downloads on this PC. It does not sell or resell market data, and is not affiliated with, '
      + 'endorsed by or sponsored by Invezgo.',
  ];
}

/** Raise it when the foreign-flow wording changes in substance: everyone is then asked again. */
export const FLOW_NOTICE_VERSION = '1';

export const FLOW_NOTICE_TITLE = 'Where foreign flow comes from';

/** The foreign-flow notice's paragraphs, in order. */
export function flowNoticeParagraphs(): string[] {
  return [
    "Chartwizard downloads foreign buying and selling from idx.co.id, the Indonesia Stock Exchange's public website, "
      + "straight to this PC, on your behalf. You are responsible for using that data within the website's terms.",
    'Foreign flow is experimental: an unofficial source with no API agreement behind it. The website can refuse the '
      + 'download, change or stop working at any time, so days can be missing.',
    'Rupiah amounts are estimates. IDX publishes foreign trades in shares; Chartwizard multiplies them by the '
      + "day's average traded price.",
    'Chartwizard is not affiliated with, endorsed by or sponsored by the Indonesia Stock Exchange.',
  ];
}

/** Raise it when the local live feed notice wording changes in substance. */
export const LIVE_BRIDGE_NOTICE_VERSION = '1';

export const LIVE_BRIDGE_NOTICE_TITLE = 'Local live feed (bring your own data)';

/** The local HTTP bridge notice's paragraphs, in order. */
export function liveBridgeNoticeParagraphs(): string[] {
  return [
    'Chartwizard opens a local HTTP listener on 127.0.0.1 (this PC only) so you can push real-time quotes, order books, '
      + 'and tape alerts from your own local script or browser tool.',
    'Chartwizard does not connect to, scrape, or fetch data from any broker on your behalf, and does not transmit, store on '
      + 'any server, sell, or redistribute real-time market data.',
    "You are solely responsible for ensuring that any data source or tool you connect complies with its provider's terms of "
      + 'service and applicable exchange rules. This feature is free and for personal research only — not investment advice.',
  ];
}
