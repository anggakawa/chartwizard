import type { SafeStorageLike } from '../../src/main/secrets';

/** A reversible stand-in for Electron's safeStorage: the "ciphertext" is the text reversed behind an `enc:` marker. */
export const fakeSafe: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: s => Buffer.from('enc:' + [...s].reverse().join('')),
  decryptString: b => {
    const text = b.toString();
    if (!text.startsWith('enc:')) throw new Error('bad blob');
    return [...text.slice(4)].reverse().join('');
  },
};
