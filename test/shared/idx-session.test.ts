import { expect, it } from 'vitest';
import { idxSessionOpen } from '../../src/shared/idx-session';

// 2026-11-10 is a Tuesday
it.each([
  ['2026-11-10T01:59:59Z', false], ['2026-11-10T02:00:00Z', true],     // 08:59:59 and 09:00 WIB
  ['2026-11-10T09:29:59Z', true], ['2026-11-10T09:30:00Z', false],     // 16:29:59 and 16:30 WIB
  ['2026-11-14T03:00:00Z', false],                                     // Saturday 10:00 WIB
  ['2026-11-13T17:30:00Z', false],                                     // Friday in UTC, Saturday 00:30 WIB
  ['2026-11-08T23:30:00Z', false], ['2026-11-09T02:00:00Z', true],     // Monday 06:30 and 09:00 WIB
])('%s → %s', (iso, open) => expect(idxSessionOpen(new Date(iso))).toBe(open));
