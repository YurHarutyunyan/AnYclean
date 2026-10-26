// Photo maintenance from a terminal.
// Usage: npm run photos -- <command>
import { resolve } from 'node:path';

import { openDb } from '../src/db';
import { localPhotoStorage } from '../src/services/photoStorage';
import { cleanupPhotos, copyPhotos } from '../src/services/photos';
import { s3ConfigFromEnv, s3PhotoStorage } from '../src/services/s3';

const USAGE = `Commands:
  copy-to-s3    copy the photos on the server disk (UPLOAD_DIR) to the PHOTOS_S3_* bucket (safe to repeat)
  cleanup       remove orphaned photo files and rows now (the server also does this once a day)`;

const db = openDb();
const local = localPhotoStorage(resolve(process.env.UPLOAD_DIR ?? 'uploads'));
const s3Config = s3ConfigFromEnv(process.env);
const [command] = process.argv.slice(2);

switch (command) {
  case 'copy-to-s3': {
    if (!s3Config) {
      console.error('Set PHOTOS_S3_BUCKET, PHOTOS_S3_ENDPOINT, PHOTOS_S3_ACCESS_KEY_ID and PHOTOS_S3_SECRET_ACCESS_KEY first.');
      process.exit(1);
    }
    const { copied, missing } = await copyPhotos(db, local, s3PhotoStorage(s3Config));
    console.log(`Copied ${copied} photos to ${s3Config.bucket}${missing ? `; ${missing} were missing on disk` : ''}.`);
    break;
  }
  case 'cleanup': {
    const storage = s3Config ? s3PhotoStorage(s3Config) : local;
    const { rows, files } = await cleanupPhotos(db, storage);
    console.log(`${storage.name}: removed ${files} orphaned files and ${rows} rows of deleted orders.`);
    break;
  }
  default:
    console.log(USAGE);
    process.exit(command ? 1 : 0);
}
