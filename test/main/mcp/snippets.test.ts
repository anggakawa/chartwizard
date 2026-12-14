// Tests for the Settings snippets that connect Claude Desktop and Claude Code to the bridge.
import { expect, it } from 'vitest';
import { mcpSnippets } from '../../../src/main/mcp/snippets';

const EXE = 'C:\\Program Files\\Chartwizard\\Chartwizard.exe';
const BRIDGE = 'C:\\Program Files\\Chartwizard\\resources\\app.asar\\out\\main\\mcp-bridge.js';

it('a packaged app runs the bridge script as Node through its own exe', () => {
  const s = mcpSnippets({ execPath: EXE, bridgeScript: BRIDGE, userDataOverride: null });
  expect(JSON.parse(s.desktopConfig)).toEqual({
    mcpServers: { chartwizard: { command: EXE, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: '1' } } },
  });
  expect(s.desktopConfig).toBe([
    '{',
    '  "mcpServers": {',
    '    "chartwizard": {',
    '      "command": "C:\\\\Program Files\\\\Chartwizard\\\\Chartwizard.exe",',
    '      "args": [',
    '        "C:\\\\Program Files\\\\Chartwizard\\\\resources\\\\app.asar\\\\out\\\\main\\\\mcp-bridge.js"',
    '      ],',
    '      "env": {',
    '        "ELECTRON_RUN_AS_NODE": "1"',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n'));
  expect(s.codeCommand).toBe(`claude mcp add chartwizard -e ELECTRON_RUN_AS_NODE=1 -- "${EXE}" "${BRIDGE}"`);
});

it('a user-data override is passed on to the bridge in both snippets', () => {
  const s = mcpSnippets({ execPath: EXE, bridgeScript: BRIDGE, userDataOverride: 'D:\\cw-test' });
  expect(JSON.parse(s.desktopConfig).mcpServers.chartwizard.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', IDX_CHART_USER_DATA: 'D:\\cw-test' });
  expect(s.codeCommand).toBe(`claude mcp add chartwizard -e ELECTRON_RUN_AS_NODE=1 -e IDX_CHART_USER_DATA="D:\\cw-test" -- "${EXE}" "${BRIDGE}"`);
});

it('a development build points at electron.exe and the bridge in out/main', () => {
  const exe = 'C:\\dev\\idx-chart\\node_modules\\electron\\dist\\electron.exe';
  const bridge = 'C:\\dev\\idx-chart\\out\\main\\mcp-bridge.js';
  const s = mcpSnippets({ execPath: exe, bridgeScript: bridge, userDataOverride: null });
  expect(JSON.parse(s.desktopConfig).mcpServers.chartwizard).toEqual({ command: exe, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1' } });
  expect(s.codeCommand).toBe(`claude mcp add chartwizard -e ELECTRON_RUN_AS_NODE=1 -- "${exe}" "${bridge}"`);
});
