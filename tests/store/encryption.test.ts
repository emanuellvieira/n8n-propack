import { describe, it, expect } from 'vitest';
import {
  encryptValue,
  decryptValue,
  isEncryptedValue,
  deriveKey,
} from '../../src/store/encryption.js';

const MASTER_KEY = 'test-master-key-that-is-at-least-32chars!';
const VAR_KEY = 'MY_API_KEY';

describe('encryption', () => {
  describe('encryptValue / decryptValue', () => {
    it('roundtrips plaintext correctly', async () => {
      const plaintext = 'sk-super-secret-value-12345';
      const encrypted = await encryptValue(plaintext, MASTER_KEY, VAR_KEY);
      const decrypted = await decryptValue(encrypted, MASTER_KEY, VAR_KEY);
      expect(decrypted).toBe(plaintext);
    });

    it('encrypts empty string', async () => {
      const encrypted = await encryptValue('', MASTER_KEY, VAR_KEY);
      const decrypted = await decryptValue(encrypted, MASTER_KEY, VAR_KEY);
      expect(decrypted).toBe('');
    });

    it('encrypts unicode content', async () => {
      const plaintext = '日本語テスト 🔑 Ñoño';
      const encrypted = await encryptValue(plaintext, MASTER_KEY, VAR_KEY);
      const decrypted = await decryptValue(encrypted, MASTER_KEY, VAR_KEY);
      expect(decrypted).toBe(plaintext);
    });

    it('produces enc.v1. prefix', async () => {
      const encrypted = await encryptValue('test', MASTER_KEY, VAR_KEY);
      expect(encrypted.startsWith('enc.v1.')).toBe(true);
    });

    it('produces different ciphertext each time (random IV)', async () => {
      const a = await encryptValue('same', MASTER_KEY, VAR_KEY);
      const b = await encryptValue('same', MASTER_KEY, VAR_KEY);
      expect(a).not.toBe(b);
    });

    it('uses different derived key for different variable keys', async () => {
      const a = await encryptValue('value', MASTER_KEY, 'VAR_A');
      const b = await encryptValue('value', MASTER_KEY, 'VAR_B');
      // Different variable keys → different ciphertext (even with same plaintext)
      expect(a).not.toBe(b);
    });
  });

  describe('wrong key detection', () => {
    it('throws with wrong master key', async () => {
      const encrypted = await encryptValue('secret', MASTER_KEY, VAR_KEY);
      await expect(
        decryptValue(encrypted, 'wrong-master-key-that-is-at-least-32chars!', VAR_KEY),
      ).rejects.toThrow();
    });

    it('throws with wrong variable key', async () => {
      const encrypted = await encryptValue('secret', MASTER_KEY, VAR_KEY);
      await expect(
        decryptValue(encrypted, MASTER_KEY, 'WRONG_VAR_KEY'),
      ).rejects.toThrow();
    });

    it('throws on corrupted ciphertext', async () => {
      const encrypted = await encryptValue('secret', MASTER_KEY, VAR_KEY);
      const corrupted = encrypted.slice(0, -4) + 'XXXX';
      await expect(
        decryptValue(corrupted, MASTER_KEY, VAR_KEY),
      ).rejects.toThrow();
    });

    it('throws on invalid format (no prefix)', async () => {
      await expect(
        decryptValue('not-encrypted', MASTER_KEY, VAR_KEY),
      ).rejects.toThrow('Invalid encrypted value format');
    });

    it('throws on too-short payload', async () => {
      await expect(
        decryptValue('enc.v1.YQ==', MASTER_KEY, VAR_KEY),
      ).rejects.toThrow('Encrypted value too short');
    });
  });

  describe('isEncryptedValue', () => {
    it('returns true for enc.v1. prefix', () => {
      expect(isEncryptedValue('enc.v1.abc123')).toBe(true);
    });

    it('returns false for plain text', () => {
      expect(isEncryptedValue('hello')).toBe(false);
    });

    it('returns false for empty string', () => {
      expect(isEncryptedValue('')).toBe(false);
    });
  });

  describe('deriveKey', () => {
    it('produces a 32-byte buffer', async () => {
      const key = await deriveKey(MASTER_KEY, VAR_KEY);
      expect(key).toBeInstanceOf(Buffer);
      expect(key.length).toBe(32);
    });

    it('is deterministic for same inputs', async () => {
      const a = await deriveKey(MASTER_KEY, VAR_KEY);
      const b = await deriveKey(MASTER_KEY, VAR_KEY);
      expect(a.equals(b)).toBe(true);
    });

    it('differs for different variable keys', async () => {
      const a = await deriveKey(MASTER_KEY, 'KEY_A');
      const b = await deriveKey(MASTER_KEY, 'KEY_B');
      expect(a.equals(b)).toBe(false);
    });
  });
});
