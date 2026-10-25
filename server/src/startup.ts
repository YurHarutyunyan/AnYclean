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
  publicUrl,
}: {
  production: boolean;
  adminPassword?: string;
  showCodes: boolean;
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
  return { errors, warnings };
}

function isLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}
