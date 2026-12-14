import { expect, it } from 'vitest';
import type { UpdateState, UpdateStatus } from '../../src/shared/update';
import { updateText } from '../../src/renderer/update-text';

const text = (state: UpdateState) => updateText({ auto: true, current: '0.3.0', state } satisfies UpdateStatus);

it('unsupported: updates work only in the installed app', () => {
  expect(text({ kind: 'unsupported' })).toBe('Updates work only in the installed app.');
});

it('idle: nothing has been checked yet', () => {
  expect(text({ kind: 'idle' })).toBe('Not checked yet.');
});

it('checking', () => {
  expect(text({ kind: 'checking' })).toBe('Checking for updates…');
});

it('up to date: the running version and the local check time, zero-padded', () => {
  // Built from local fields, so the expectation holds in every time zone.
  const checkedAt = new Date(2026, 9, 24, 9, 5).getTime();
  expect(text({ kind: 'up-to-date', checkedAt })).toBe('Chartwizard 0.3.0 is up to date (checked 09:05).');
});

it('downloading: the offered version and the percentage', () => {
  expect(text({ kind: 'downloading', version: '0.4.0', percent: 42 })).toBe('Downloading 0.4.0… 42%');
});

it('ready: the downloaded version', () => {
  expect(text({ kind: 'ready', version: '0.4.0' })).toBe('Chartwizard 0.4.0 is ready to install.');
});

it('error: the message, and that it tries again later while auto-update is on', () => {
  expect(text({ kind: 'error', message: 'offline', checkedAt: 0 })).toBe("Couldn't get the update: offline. It tries again later.");
});

it('error: with auto-update off there is no promise to try again', () => {
  const s: UpdateStatus = { auto: false, current: '0.3.0', state: { kind: 'error', message: 'offline', checkedAt: 0 } };
  expect(updateText(s)).toBe("Couldn't get the update: offline.");
});

it('error: a message that already ends in a period gets a single period', () => {
  expect(text({ kind: 'error', message: 'Not found.', checkedAt: 0 })).toBe("Couldn't get the update: Not found. It tries again later.");
  const s: UpdateStatus = { auto: false, current: '0.3.0', state: { kind: 'error', message: 'Not found.', checkedAt: 0 } };
  expect(updateText(s)).toBe("Couldn't get the update: Not found.");
});
