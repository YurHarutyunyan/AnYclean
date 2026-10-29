import { HttpError } from '../errors';
import { PHOTO_TYPES } from './photoStorage';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, offset: number, text: string) =>
  [...text].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));

/** ISO media brands of still images (HEIC/HEIF); an MP4's brand (mp42, isom...) is not one of them. */
const HEIC_BRANDS = ['heic', 'heif', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'];

/**
 * The image type the first bytes show: JPEG, PNG, WebP or HEIC/HEIF (both reported as 'image/heic'); null for
 * anything else. The type a client claims proves nothing, so uploads are judged by this.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && startsWith(bytes, 1, 'PNG') && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (startsWith(bytes, 0, 'RIFF') && startsWith(bytes, 8, 'WEBP')) return 'image/webp';
  if (startsWith(bytes, 4, 'ftyp') && HEIC_BRANDS.some((brand) => startsWith(bytes, 8, brand))) return 'image/heic';
  return null;
}

/** The sniffed type for the claimed one (HEIF is HEIC for this purpose). */
const family = (type: string) => (type === 'image/heif' ? 'image/heic' : type);

/**
 * The photo of an upload form field, checked: it must be a file of an accepted type, at most MAX_PHOTO_BYTES,
 * and its bytes must be an image of the type it claims. Returns what to store.
 */
export async function readImageUpload(file: unknown): Promise<{ bytes: Uint8Array; type: string; ext: string }> {
  if (!(file instanceof File)) throw new HttpError(400, 'invalid_input');
  const ext = PHOTO_TYPES[file.type];
  if (!ext) throw new HttpError(400, 'invalid_photo');
  if (file.size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffImageType(bytes) !== family(file.type)) throw new HttpError(400, 'invalid_photo');
  return { bytes, type: file.type, ext };
}
