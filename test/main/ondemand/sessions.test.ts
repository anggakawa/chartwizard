import { describe, expect, it } from 'vitest';
import { lastSessionDate, marketProvisionalDate, US_CLOSE_MINUTES } from '../../../src/main/ondemand/sessions';

describe('market session dates', () => {
  it('closes the US session at 16:30 New York', () => {
    expect(US_CLOSE_MINUTES).toBe(990);
  });

  it('crypto: yesterday UTC, today provisional', () => {
    const t = new Date('2026-11-02T00:05:00Z');
    expect(lastSessionDate('CC', t)).toBe(20261101);
    expect(marketProvisionalDate('CC', t)).toBe(20261102);
  });

  it('US before and after the close (EST, UTC-5)', () => {
    expect(lastSessionDate('US', new Date('2026-11-03T21:00:00Z'))).toBe(20261102); // Tue 16:00 NY
    expect(lastSessionDate('US', new Date('2026-11-03T21:31:00Z'))).toBe(20261103); // Tue 16:31 NY
    expect(marketProvisionalDate('US', new Date('2026-11-03T21:00:00Z'))).toBe(20261103);
    expect(marketProvisionalDate('US', new Date('2026-11-03T21:31:00Z'))).toBeNull();
  });

  it('US at exactly 16:30 New York counts the day as complete', () => {
    expect(lastSessionDate('US', new Date('2026-11-03T21:30:00Z'))).toBe(20261103);
    expect(marketProvisionalDate('US', new Date('2026-11-03T21:30:00Z'))).toBeNull();
  });

  it('US on a Monday morning and a Saturday', () => {
    expect(lastSessionDate('US', new Date('2026-11-02T14:00:00Z'))).toBe(20261030); // Mon 09:00 NY → Fri
    expect(lastSessionDate('US', new Date('2026-10-31T18:00:00Z'))).toBe(20261030); // Sat → Fri
    expect(marketProvisionalDate('US', new Date('2026-10-31T18:00:00Z'))).toBeNull();
    expect(lastSessionDate('US', new Date('2026-11-01T18:00:00Z'))).toBe(20261030); // Sun → Fri
  });

  it('US across the daylight-saving change (EDT, UTC-4)', () => {
    expect(lastSessionDate('US', new Date('2026-10-30T20:31:00Z'))).toBe(20261030); // Fri 16:31 EDT
    expect(lastSessionDate('US', new Date('2026-10-30T20:29:00Z'))).toBe(20261029); // Fri 16:29 EDT
  });

  it('US uses the New York date, not the UTC date', () => {
    expect(lastSessionDate('US', new Date('2026-11-04T02:00:00Z'))).toBe(20261103); // Tue 21:00 NY
    expect(marketProvisionalDate('US', new Date('2026-11-03T15:00:00Z'))).toBe(20261103); // Tue 10:00 NY
  });
});
