const COOKIE = 'officina_session';

export const readCookie = (request: Request, cookie = COOKIE): string | null => {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === cookie) return value.join('=') || null;
  }
  return null;
};

export const sessionCookie = (value: string, maxAgeMs: number, secure: boolean) =>
  [
    `${COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    secure ? 'Secure' : null
  ]
    .filter(Boolean)
    .join('; ');
