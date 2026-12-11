import type { Random } from '../engine';

const SECRET_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const browserRandom: Random = {
  id: () => crypto.randomUUID(),
  secret(length) {
    // Rejection sampling: 256 is not a multiple of 62, so a plain modulo would favour early characters.
    const limit = 256 - (256 % SECRET_ALPHABET.length);
    let result = '';
    while (result.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
        if (byte < limit && result.length < length) {
          result += SECRET_ALPHABET.charAt(byte % SECRET_ALPHABET.length);
        }
      }
    }
    return result;
  },
};
