export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  // An answer cut off half way fails here, so it is never taken for an empty one.
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  // Never empty, since a view shows an error only when it has words: a proxy answers without JSON,
  // and HTTP/2 has no status text.
  throw new ApiError(
    response.status,
    body.error || response.statusText || `Officina answered ${response.status}`
  );
};

export const get = <T>(path: string) => request<T>(path);

/** The header proves the request came from this page; the API refuses changes without it. */
export const post = <T>(path: string, body: unknown = {}) =>
  request<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-officina-request': '1' },
    body: JSON.stringify(body)
  });
