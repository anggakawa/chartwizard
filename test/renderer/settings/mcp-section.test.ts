// Tests for Settings → AI agents (MCP): what each plan and toggle state shows, rendered without a window.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { McpView } from '../../../src/shared/ipc';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { lastUsedText, McpPanel } = await import('../../../src/renderer/settings/McpSection');

const VIEW: McpView = { enabled: false, write: false, lastUsed: null, desktopConfig: '{ "mcpServers": {} }', codeCommand: 'claude mcp add chartwizard -- "x"' };
const panel = (view: Partial<McpView>, pro: boolean) => renderToStaticMarkup(createElement(McpPanel, {
  view: { ...VIEW, ...view }, pro, busy: false, copied: null, onToggle: () => {}, onToggleWrite: () => {}, onCopy: () => {}, onUnlock: () => {},
}));

it('the last use reads as local HH:MM, or Not used yet', () => {
  expect(lastUsedText(null)).toBe('Not used yet');
  expect(lastUsedText(new Date(2026, 9, 28, 9, 5).getTime())).toBe('Last used by an agent: 09:05');
  expect(lastUsedText(new Date(2026, 9, 28, 14, 32).getTime())).toBe('Last used by an agent: 14:32');
});
it('the free plan sees the section locked with Unlock Pro and no toggle', () => {
  const html = panel({}, false);
  expect(html).toContain('Unlock Pro');
  expect(html).not.toContain('data-testid="mcp-toggle"');
  expect(html).not.toContain('data-testid="mcp-desktop-config"');
});
it('a lapsed licence with the toggle still on can turn it off', () => {
  const html = panel({ enabled: true }, false);
  expect(html).toContain('Unlock Pro');
  expect(html).toContain('data-testid="mcp-toggle"');
  expect(html).not.toContain('data-testid="mcp-desktop-config"');
});
it('Pro with the toggle off shows only the toggle', () => {
  const html = panel({}, true);
  expect(html).toContain('Allow AI agents to read Chartwizard data and change the engine thresholds');
  expect(html).not.toContain('checked=""');
  expect(html).not.toContain('Unlock Pro');
  expect(html).not.toContain('data-testid="mcp-code-command"');
});
it('Pro with the toggle on shows both snippets, the last use and the privacy sentence', () => {
  const html = panel({ enabled: true }, true);
  expect(html).toContain('checked=""');
  expect(html).toContain('data-testid="mcp-desktop-config">{ &quot;mcpServers&quot;: {} }</pre>');
  expect(html).toContain('data-testid="mcp-code-command">claude mcp add chartwizard -- &quot;x&quot;</pre>');
  expect(html).toContain('data-testid="mcp-last-used">Not used yet</p>');
  expect(html).toContain('What an agent reads is sent to that agent&#x27;s AI provider.');
});
