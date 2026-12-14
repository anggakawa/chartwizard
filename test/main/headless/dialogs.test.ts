import { expect, it } from 'vitest';
import { headlessDialogs } from '../../../src/main/headless/dialogs';
import { captureLog } from '../../helpers/log';

it('every dialog answers cancelled, and a link is logged rather than opened', async () => {
  const { log, lines } = captureLog();
  const d = headlessDialogs(log);
  expect(await d.saveFile('x.csv', [])).toBeNull();
  expect(await d.openFile([])).toBeNull();
  expect(await d.confirm('Sure?', '')).toBe(false);
  await expect(d.openExternal('https://x.test')).resolves.toBeUndefined();
  expect(lines).toEqual(['info not opened (headless): https://x.test']);
});
