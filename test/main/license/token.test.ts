import { expect, it } from 'vitest';
import type { LicenseClaims } from '../../../src/shared/license';
import { generateSigningKey, signToken, verifyToken } from '../../../src/main/license/token';

const claims = (kid: string): LicenseClaims => ({
  v: 1,
  email: 'a@b.co',
  deviceId: 'dev-1',
  plan: 'monthly',
  paidUntil: 2_000_000_000,
  checkedAt: 1_900_000_000,
  validUntil: 1_950_000_000,
  kid,
});

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

it('round-trips claims through sign and verify', () => {
  const k = generateSigningKey();
  const c = claims(k.kid);
  const token = signToken(c, k);
  expect(verifyToken(token, { [k.kid]: k.publicKeyPem })).toEqual(c);
});

it('rejects a token whose claims were changed after signing', () => {
  const k = generateSigningKey();
  const c = claims(k.kid);
  const [, sig] = signToken(c, k).split('.');
  const forged = `${b64({ ...c, paidUntil: c.paidUntil + 1 })}.${sig}`;
  expect(verifyToken(forged, { [k.kid]: k.publicKeyPem })).toBeNull();
});

it('rejects a token signed by another key pair under the same kid', () => {
  const k = generateSigningKey();
  const other = generateSigningKey();
  const token = signToken(claims(k.kid), k);
  expect(verifyToken(token, { [k.kid]: other.publicKeyPem })).toBeNull();
});

it('rejects a kid that is not trusted', () => {
  const k = generateSigningKey();
  const other = generateSigningKey();
  const token = signToken(claims(k.kid), k);
  expect(verifyToken(token, { [other.kid]: other.publicKeyPem })).toBeNull();
  expect(verifyToken(token, {})).toBeNull();
});

it.each(['abc', '', 'a.b.c', '.', 'a.'])('rejects the malformed token %j', (t) => {
  const k = generateSigningKey();
  expect(verifyToken(t, { [k.kid]: k.publicKeyPem })).toBeNull();
});

it('rejects a validly signed token with a missing or wrongly typed claim', () => {
  const k = generateSigningKey();
  const { deviceId: _omitted, ...missing } = claims(k.kid);
  const bad: unknown[] = [missing, { ...claims(k.kid), paidUntil: '2000000000' }, { ...claims(k.kid), plan: 'weekly' }, { ...claims(k.kid), v: 2 }];
  for (const c of bad) {
    const token = signToken(c as LicenseClaims, k);
    expect(verifyToken(token, { [k.kid]: k.publicKeyPem })).toBeNull();
  }
});

it('refuses to sign claims whose kid is not the signer’s', () => {
  const k = generateSigningKey();
  expect(() => signToken(claims('other-kid'), k)).toThrow();
});

it('generates a fresh kid and a usable key pair each call', () => {
  const a = generateSigningKey();
  const b = generateSigningKey();
  expect(a.kid).not.toBe(b.kid);
  expect(a.kid).toMatch(/^[0-9a-f]{8}$/);
  const c = claims(a.kid);
  expect(verifyToken(signToken(c, a), { [a.kid]: a.publicKeyPem })).toEqual(c);
});

it('accepts the developer plan', () => {
  const k = generateSigningKey();
  const c = { ...claims(k.kid), plan: 'developer' as const };
  expect(verifyToken(signToken(c, k), { [k.kid]: k.publicKeyPem })).toEqual(c);
});
