// Smallest byte strings that start like each image type the server accepts (the rest of the file isn't checked).
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

const HEADERS: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0, 0, 0x10],
  'image/png': [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a],
  'image/webp': [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')],
  'image/heic': [0, 0, 0, 0x18, ...ascii('ftypheic'), 0, 0, 0, 0],
  'image/heif': [0, 0, 0, 0x18, ...ascii('ftypmif1'), 0, 0, 0, 0],
};

/** Bytes that look like an image of the type (JPEG for anything else). */
export const imageBytes = (type = 'image/jpeg') => new Uint8Array(HEADERS[type] ?? HEADERS['image/jpeg']);

export const imageFile = (type = 'image/jpeg', name = 'p.jpg') => new File([imageBytes(type)], name, { type });
