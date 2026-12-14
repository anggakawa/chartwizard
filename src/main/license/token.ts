// Signs and verifies Pro licence tokens. Used by the app's main process and by the licence server, so it imports only `node:crypto`.
// A token is `base64url(JSON claims) + "." + base64url(Ed25519 signature)`; the signature covers the base64url text of the first part.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import type { LicenseClaims } from '../../shared/license';

/** Public keys the app trusts, by `kid`; each is an SPKI PEM. More than one lets the server rotate its signing key. */
export type TrustedKeys = Record<string, string>;
export type Signer = { kid: string; privateKeyPem: string };

export function signToken(claims: LicenseClaims, signer: Signer): string {
  if (claims.kid !== signer.kid) throw new Error('Claims kid does not match the signing key');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = sign(null, Buffer.from(body), createPrivateKey(signer.privateKeyPem));
  return `${body}.${signature.toString('base64url')}`;
}

/** The claims a token carries, or null for anything malformed, untrusted, forged or wrongly typed. Never throws. */
export function verifyToken(token: string, trusted: TrustedKeys): LicenseClaims | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, signature] = parts;
    const claims = parseClaims(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    if (claims === null || !Object.hasOwn(trusted, claims.kid)) return null;
    const ok = verify(null, Buffer.from(body), createPublicKey(trusted[claims.kid]), Buffer.from(signature, 'base64url'));
    return ok ? claims : null;
  } catch {
    return null;
  }
}

/** A new Ed25519 key pair; its `kid` is the first 8 hex characters of the SHA-256 of the public key's DER. */
export function generateSigningKey(): { kid: string; privateKeyPem: string; publicKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const kid = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 8);
  return {
    kid,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The claims in `raw` with every field checked, or null when any is missing or the wrong type. Extra fields are dropped. */
function parseClaims(raw: unknown): LicenseClaims | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (c.v !== 1) return null;
  if (typeof c.email !== 'string' || typeof c.deviceId !== 'string' || typeof c.kid !== 'string') return null;
  if (c.plan !== 'monthly' && c.plan !== 'yearly' && c.plan !== 'developer') return null;
  if (!isNum(c.paidUntil) || !isNum(c.checkedAt) || !isNum(c.validUntil)) return null;
  return { v: 1, email: c.email, deviceId: c.deviceId, plan: c.plan, paidUntil: c.paidUntil, checkedAt: c.checkedAt, validUntil: c.validUntil, kid: c.kid };
}
