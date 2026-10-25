import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR ?? 'uploads');
mkdirSync(UPLOAD_DIR, { recursive: true });
