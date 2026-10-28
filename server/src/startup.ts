/** The shortest dispatcher panel password accepted in production. */
export const MIN_ADMIN_PASSWORD = 16;

/**
 * Checks the settings before the server starts. `errors` stop it (production without a long panel password);
 * `warnings` are printed loudly (sign-in codes shown in the app while the server is reachable from outside).
 */
export function checkStartup({
  production,
  adminPassword,
  showCodes,
  testPayments = false,
  publicUrl,
}: {
  production: boolean;
  adminPassword?: string;
  showCodes: boolean;
  /** PAYMENTS=test: card orders count as paid after a page that charges nothing. */
  testPayments?: boolean;
  publicUrl: string;
}): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (production && (adminPassword ?? '').length < MIN_ADMIN_PASSWORD) {
    errors.push(
      `NODE_ENV=production needs ADMIN_PASSWORD of at least ${MIN_ADMIN_PASSWORD} characters (try: openssl rand -hex 16)`,
    );
  }
  if (showCodes && !isLocal(publicUrl)) {
    warnings.push(
      `SHOW_CODES=1 with the public address ${publicUrl}: anyone can sign in as any phone number. Test servers only.`,
    );
  }
  if (testPayments && !isLocal(publicUrl)) {
    warnings.push(
      `PAYMENTS=test with the public address ${publicUrl}: anyone can mark a card order paid without paying. Test servers only.`,
    );
  }
  return { errors, warnings };
}

/** CLEANER_SHARE_PERCENT: a number from 0 to 100 (default 50); null when it isn't one. */
export function parseSharePercent(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return 50;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

function isLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}
