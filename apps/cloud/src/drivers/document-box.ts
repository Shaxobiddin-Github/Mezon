import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSION = 'v1';

/**
 * Encrypts a driver's document file before it reaches the database (AES-256-GCM), so a database
 * dump or a backup alone does not show anyone's passport. The key comes from the server
 * environment. `slot` (account and document id) is authenticated with the ciphertext: a file
 * copied onto another document's row does not open.
 */
export class DocumentBox {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    if (keyMaterial.length < 32) {
      throw new Error('DocumentBox needs at least 32 characters of key material');
    }
    // Its own label: the same environment value gives a different key than for provider secrets.
    this.key = createHash('sha256').update(`guzar-driver-documents:${keyMaterial}`).digest();
  }

  seal(content: Buffer, slot: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(slot, 'utf8'));
    const data = Buffer.concat([cipher.update(content), cipher.final()]);
    return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
  }

  /** Returns null when the text was not sealed with this key for this slot. */
  open(sealed: string, slot: string): Buffer | null {
    const dot = sealed.indexOf('.');
    if (dot < 0 || sealed.slice(0, dot) !== VERSION) return null;
    const raw = Buffer.from(sealed.slice(dot + 1), 'base64');
    if (raw.length < 28) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(slot, 'utf8'));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    } catch {
      return null;
    }
  }
}

export const documentSlot = (accountId: string, documentId: string): string =>
  `${accountId}:${documentId}`;

/**
 * What the bytes really are, by their first bytes. The declared content type comes from the
 * client and is not trusted: a file is stored only when its content matches it.
 */
export function sniffContentType(content: Buffer): string | null {
  if (content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    content.length >= 8 &&
    content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  ) {
    return 'image/png';
  }
  if (
    content.length >= 12 &&
    content.subarray(0, 4).toString('latin1') === 'RIFF' &&
    content.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (content.length >= 5 && content.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}
