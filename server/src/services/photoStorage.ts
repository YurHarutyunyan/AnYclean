// Where customer photos are kept: the server disk (default) or an S3-compatible bucket (see s3.ts).
// Photos are private: the API serves them after an access check (routes/photos.ts), never the storage directly.
import { createReadStream } from 'node:fs';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

/** A photo as read back from storage. */
export type StoredPhoto = { body: ReadableStream<Uint8Array>; size?: number };

export interface PhotoStorage {
  /** Shown in the startup log, e.g. "local disk" or "S3 bucket havaqarar-photos". */
  readonly name: string;
  save(key: string, data: Uint8Array, contentType: string): Promise<void>;
  /** null when there is no such photo. */
  read(key: string): Promise<StoredPhoto | null>;
  /** Deleting a photo that is already gone is not an error. */
  delete(key: string): Promise<void>;
  /** Every stored photo, for the orphan cleanup. */
  list(): AsyncIterable<{ key: string; modifiedAt: Date }>;
}

/** File type by extension; photo keys are `<32 hex>.<ext>`. */
export const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};
const TYPE_BY_EXT = Object.fromEntries(Object.entries(PHOTO_TYPES).map(([type, ext]) => [ext, type]));

/**
 * What a key the server made looks like. Anything else (a path, another program's file in the bucket or folder)
 * is never read, written or deleted, so a mistyped folder or a shared bucket can't lose other data.
 */
export const PHOTO_KEY = /^[0-9a-f]{32}\.(jpg|png|webp|heic|heif)$/;

export const isPhotoKey = (key: string) => PHOTO_KEY.test(key);

export function contentTypeOf(key: string): string {
  return TYPE_BY_EXT[key.slice(key.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
}

export function assertPhotoKey(key: string) {
  if (!isPhotoKey(key)) throw new Error(`Not a photo key: ${key}`);
}

/** Photos as files in one folder (UPLOAD_DIR). The folder is created on the first save. */
export function localPhotoStorage(dir: string): PhotoStorage {
  return {
    name: `local disk (${dir})`,
    async save(key, data) {
      assertPhotoKey(key);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, key), data);
    },
    async read(key) {
      if (!isPhotoKey(key)) return null;
      const path = join(dir, key);
      try {
        const { size } = await stat(path);
        return { body: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, size };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async delete(key) {
      assertPhotoKey(key);
      await unlink(join(dir, key)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
    },
    async *list() {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
      for (const key of names.filter(isPhotoKey)) {
        const info = await stat(join(dir, key)).catch(() => null);
        if (info?.isFile()) yield { key, modifiedAt: info.mtime };
      }
    },
  };
}

/** Photos in memory, for tests. */
export function memoryPhotoStorage(): PhotoStorage & { files: Map<string, { data: Uint8Array; modifiedAt: Date }> } {
  const files = new Map<string, { data: Uint8Array; modifiedAt: Date }>();
  return {
    name: 'memory',
    files,
    async save(key, data) {
      assertPhotoKey(key);
      files.set(key, { data, modifiedAt: new Date() });
    },
    async read(key) {
      const file = files.get(key);
      if (!file) return null;
      return { body: new Blob([file.data as Uint8Array<ArrayBuffer>]).stream(), size: file.data.byteLength };
    },
    async delete(key) {
      files.delete(key);
    },
    async *list() {
      for (const [key, { modifiedAt }] of files) yield { key, modifiedAt };
    },
  };
}
