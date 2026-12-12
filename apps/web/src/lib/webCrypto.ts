import type { CryptoPort, SymmetricKeyHandle } from '@siutracker/core';

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前环境不是安全上下文（HTTPS / localhost），无法使用 WebCrypto 校验或端到端加密。');
  }
  return subtle;
}

export const webCryptoPort: CryptoPort = {
  randomBytes(length: number): Uint8Array {
    const buf = new Uint8Array(length);
    globalThis.crypto.getRandomValues(buf);
    return buf;
  },
  async sha256Hex(data: Uint8Array): Promise<string> {
    const digest = await requireSubtle().digest('SHA-256', new Uint8Array(data));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  },
  async deriveAesGcmKey(passphrase: Uint8Array, salt: Uint8Array, iterations: number): Promise<SymmetricKeyHandle> {
    const subtle = requireSubtle();
    const base = await subtle.importKey('raw', new Uint8Array(passphrase), 'PBKDF2', false, ['deriveKey']);
    const derived = await subtle.deriveKey(
      { name: 'PBKDF2', salt: new Uint8Array(salt), iterations, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );
    return derived as unknown as SymmetricKeyHandle;
  },
  async exportKeyRaw(key: SymmetricKeyHandle): Promise<Uint8Array> {
    const raw = await requireSubtle().exportKey('raw', key as unknown as CryptoKey);
    return new Uint8Array(raw);
  },
  async importKeyRaw(raw: Uint8Array): Promise<SymmetricKeyHandle> {
    const imported = await requireSubtle().importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, true, [
      'encrypt',
      'decrypt',
    ]);
    return imported as unknown as SymmetricKeyHandle;
  },
  async encryptAesGcm(key, iv, plaintext, aad): Promise<Uint8Array> {
    const out = await requireSubtle().encrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
      key as unknown as CryptoKey,
      new Uint8Array(plaintext),
    );
    return new Uint8Array(out);
  },
  async decryptAesGcm(key, iv, ciphertext, aad): Promise<Uint8Array | null> {
    try {
      const out = await requireSubtle().decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
        key as unknown as CryptoKey,
        new Uint8Array(ciphertext),
      );
      return new Uint8Array(out);
    } catch (error) {
      // An unavailable crypto backend is not evidence that a peer is corrupt.
      if (error instanceof Error && error.name === 'OperationError') return null;
      throw error;
    }
  },
};
