import crypto from 'node:crypto';

export type VerifiedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface IdCardValidationSuccess {
  ok: true;
  hash: string;
  mime: VerifiedImageMime;
  width: number;
  height: number;
  dataUri: string;
}

export interface IdCardValidationFailure {
  ok: false;
  error: string;
}

export type IdCardValidationResult = IdCardValidationSuccess | IdCardValidationFailure;

const MIN_CARD_BYTES = 2048;
const MAX_CARD_BYTES = 3 * 1024 * 1024;
const MIN_WIDTH = 120;
const MIN_HEIGHT = 80;

function detectImageTypeAndDimensions(
  buf: Buffer
): { mime: VerifiedImageMime; width: number; height: number } | null {
  if (buf.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    if (buf.toString('ascii', 12, 16) === 'IHDR') {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return { mime: 'image/png', width, height };
    }
    return null;
  }

  // GIF: GIF87a or GIF89a
  const gifSig = buf.toString('ascii', 0, 6);
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return { mime: 'image/gif', width, height };
  }

  // WEBP: RIFF....WEBP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { mime: 'image/webp', width, height };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return { mime: 'image/webp', width, height };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { mime: 'image/webp', width, height };
    }
    return { mime: 'image/webp', width: 320, height: 200 };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (offset + 4 >= buf.length) break;
      const segmentLen = buf.readUInt16BE(offset + 2);
      if (segmentLen < 2) break;
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 9 <= buf.length) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        return { mime: 'image/jpeg', width, height };
      }
      offset += 2 + segmentLen;
    }
  }

  return null;
}

export function hashImageBuffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function hashDataUriBytes(dataUri: string): string {
  const commaIdx = dataUri.indexOf(',');
  if (commaIdx === -1) {
    return crypto.createHash('sha256').update(dataUri).digest('hex');
  }
  const raw = Buffer.from(dataUri.slice(commaIdx + 1), 'base64');
  return hashImageBuffer(raw);
}

export function validateAndHashIdCard(buffer?: Buffer): IdCardValidationResult {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Please upload your Student ID card image.' };
  }
  if (buffer.length < MIN_CARD_BYTES) {
    return {
      ok: false,
      error: 'ID card image is too small or empty. Please upload a clear Student ID card photo.',
    };
  }
  if (buffer.length > MAX_CARD_BYTES) {
    return {
      ok: false,
      error: 'ID card image exceeds 3 MB. Please upload a smaller PNG, JPG, or WEBP image.',
    };
  }

  const parsed = detectImageTypeAndDimensions(buffer);
  if (!parsed) {
    return {
      ok: false,
      error: 'Invalid image file. Only genuine PNG, JPG, WEBP, or GIF ID card photos are accepted.',
    };
  }
  if (parsed.width < MIN_WIDTH || parsed.height < MIN_HEIGHT) {
    return {
      ok: false,
      error: `ID card photo resolution (${parsed.width}×${parsed.height}) is too small. Minimum required is ${MIN_WIDTH}×${MIN_HEIGHT}px.`,
    };
  }

  const hash = hashImageBuffer(buffer);
  const dataUri = `data:${parsed.mime};base64,${buffer.toString('base64')}`;

  return {
    ok: true,
    hash,
    mime: parsed.mime,
    width: parsed.width,
    height: parsed.height,
    dataUri,
  };
}

export function verifyRegisteredIdCard(
  buffer: Buffer | undefined,
  expectedHash: string
): { ok: true; hash: string } | { ok: false; error: string } {
  const checked = validateAndHashIdCard(buffer);
  if (!checked.ok) {
    return checked;
  }

  const a = Buffer.from(checked.hash, 'utf8');
  const b = Buffer.from(expectedHash || '', 'utf8');
  if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      error:
        'Image authentication failed: You can only log in using your registered Student ID card picture, not any other image.',
    };
  }

  return { ok: true, hash: checked.hash };
}
