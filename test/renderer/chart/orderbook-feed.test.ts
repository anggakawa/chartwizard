// The scalp panel's "Connect a Local Live Feed" prompt: shown only when no feed can fill it.
import { expect, it, vi } from 'vitest';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { orderbookFeedOn } = await import('../../../src/renderer/chart/OrderbookPanel');

it('an add-on user with the local feed off never sees the prompt, book or not', () => {
  expect(orderbookFeedOn({ bridgeEnabled: false, addonServes: true })).toBe(true);
});

it('the local feed on fills it too; neither shows the prompt', () => {
  expect(orderbookFeedOn({ bridgeEnabled: true, addonServes: false })).toBe(true);
  expect(orderbookFeedOn({ bridgeEnabled: false, addonServes: false })).toBe(false);
});
