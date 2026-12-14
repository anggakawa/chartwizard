import { beforeEach, expect, it, vi } from 'vitest';
import { electronDialogs } from '../../../src/main/electron/dialogs';

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn() }));
vi.mock('electron', () => ({ dialog }));

type Win = { isDestroyed(): boolean };
const live: Win = { isDestroyed: () => false };
const dead: Win = { isDestroyed: () => true };
const dialogsFor = (w: Win | null) => electronDialogs(() => w as never);
const CSV = [{ name: 'CSV', extensions: ['csv'] }];

beforeEach(() => vi.clearAllMocks());

it('saveFile asks over the window and answers the chosen path, or null when canceled', async () => {
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: 'D:\\out\\scan.csv' });
  expect(await dialogsFor(live).saveFile('scan.csv', CSV)).toBe('D:\\out\\scan.csv');
  expect(dialog.showSaveDialog.mock.calls).toEqual([[live, { defaultPath: 'scan.csv', filters: CSV }]]);
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: 'D:\\out\\scan.csv' });
  expect(await dialogsFor(live).saveFile('scan.csv', CSV)).toBeNull();
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '' });
  expect(await dialogsFor(live).saveFile('scan.csv', CSV)).toBeNull();
});

it('openFile picks one existing file, or null when canceled', async () => {
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['D:\\b.sqlite'] });
  expect(await dialogsFor(live).openFile(CSV)).toBe('D:\\b.sqlite');
  expect(dialog.showOpenDialog.mock.calls).toEqual([[live, { properties: ['openFile'], filters: CSV }]]);
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: ['D:\\b.sqlite'] });
  expect(await dialogsFor(live).openFile(CSV)).toBeNull();
  dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] });
  expect(await dialogsFor(live).openFile(CSV)).toBeNull();
});

it('confirm is a question that defaults to Cancel and is true only for Continue', async () => {
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
  expect(await dialogsFor(live).confirm('Restore this backup?', 'details')).toBe(true);
  expect(dialog.showMessageBox.mock.calls).toEqual([[live, {
    type: 'question', message: 'Restore this backup?', detail: 'details', buttons: ['Continue', 'Cancel'], defaultId: 1, cancelId: 1,
  }]]);
  dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
  expect(await dialogsFor(live).confirm('m', 'd')).toBe(false);
});

it('without a live window the dialogs open unparented', async () => {
  dialog.showMessageBox.mockResolvedValue({ response: 1 });
  await dialogsFor(null).confirm('m', 'd');
  await dialogsFor(dead).confirm('m', 'd');
  for (const call of dialog.showMessageBox.mock.calls) expect(call).toHaveLength(1);
});
