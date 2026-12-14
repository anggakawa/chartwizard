import { expect, it } from 'vitest';
import { wibDateTime } from '../../src/shared/live';

it('formats a time in WIB', () => expect(wibDateTime(Date.UTC(2026, 10, 10, 10, 4) / 1000)).toBe('2026-11-10 17:04 WIB'));
it('rolls the date over at 17:00 UTC', () => expect(wibDateTime(Date.UTC(2026, 10, 10, 17, 30) / 1000)).toBe('2026-11-11 00:30 WIB'));
