import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  hkdf,
} from 'node:crypto';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;       // 96-bit IV (NIST recommended for GCM)
const TAG_LENGTH = 16;      // 128-bit auth tag
const KEY_LENGTH = 32;      // 256-bit key
const HKDF_HASH = 'sha256';
const HKDF_SALT = 'n8n-propack-vars-v1';
const PREFIX = 'enc.v1.';

// ---------------------------------------------------------------------------
// Key derivation
// ---------------------------------------------------------------------------

/**
 * Derive a per-variable encryption key from the master key using HKDF.
 * Each variable gets a unique derived key based on its key name,
 * so compromising one doesn't reveal others.
 */
export function deriveKey(masterKey: string, variableKey: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    hkdf(HKDF_HASH, masterKey, HKDF_SALT, variableKey, KEY_LENGTH, (err, key) => {
      if (err) reject(err);
      else resolve(Buffer.from(key));
    });
  });
}

// ---------------------------------------------------------------------------
// Encrypt / Decrypt
// ---------------------------------------------------------------------------

/**
 * Encrypt a plaintext value with AES-256-GCM.
 * Returns: "enc.v1.<base64(iv + ciphertext + authTag)>"
 */
export async function encryptValue(
  plaintext: string,
  masterKey: string,
  variableKey: string,
): Promise<string> {
  const key = await deriveKey(masterKey, variableKey);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  // iv (12) + ciphertext (N) + tag (16)
  const combined = Buffer.concat([iv, encrypted, tag]);
  return PREFIX + combined.toString('base64');
}

/**
 * Decrypt a value produced by encryptValue().
 */
export async function decryptValue(
  encrypted: string,
  masterKey: string,
  variableKey: string,
): Promise<string> {
  if (!encrypted.startsWith(PREFIX)) {
    throw new Error('Invalid encrypted value format');
  }

  const key = await deriveKey(masterKey, variableKey);
  const combined = Buffer.from(encrypted.slice(PREFIX.length), 'base64');

  if (combined.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error('Encrypted value too short');
  }

  const iv = combined.subarray(0, IV_LENGTH);
  const tag = combined.subarray(combined.length - TAG_LENGTH);
  const ciphertext = combined.subarray(IV_LENGTH, combined.length - TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/** Check if a value is in the encrypted format. */
export function isEncryptedValue(value: string): boolean {
  return value.startsWith(PREFIX);
}
