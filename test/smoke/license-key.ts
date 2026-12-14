// One Ed25519 key pair for the smoke tests, made when this file is imported. The seed signs the Pro token with it and each spec hands the
// public half to the app through IDX_CHART_LICENSE_TEST_KEY, which an unpackaged build trusts under the kid `test`.
import { generateSigningKey } from '../../src/main/license/token';

const key = generateSigningKey();

export const TEST_SIGNER = { kid: 'test', privateKeyPem: key.privateKeyPem };
export const TEST_PUBLIC_PEM = key.publicKeyPem;
