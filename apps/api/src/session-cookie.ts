const COOKIE = 'officina_session';

export const readCookie = (request: Request, cookie = COOKIE): string | null => {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === cookie) return value.join('=') || null;
  }
  return null;
};

/** A cookie no script reads and no other site's form sends, for `path` and what is under it. */
export const cookie = (
  name: string,
  value: string,
  options: { readonly path: string; readonly maxAgeMs: number; readonly secure: boolean }
): string =>
  [
    `${name}=${value}`,
    `Path=${options.path}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(options.maxAgeMs / 1000)}`,
    ...(options.secure ? ['Secure'] : [])
  ].join('; ');

export const sessionCookie = (value: string, maxAgeMs: number, secure: boolean) =>
  cookie(COOKIE, value, { path: '/', maxAgeMs, secure });
