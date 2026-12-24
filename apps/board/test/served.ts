export interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/**
 * Answers every request the board sends with what `answer` returns, a `Response` or the JSON of
 * one, and keeps them in order. `restore` gives the page its own `fetch` back.
 */
export const serve = (answer: (request: SentRequest) => unknown) => {
  const own = globalThis.fetch;
  const requests: SentRequest[] = [];
  const served = async (input: string | URL | Request, init?: RequestInit) => {
    const request = {
      method: init?.method ?? 'GET',
      path: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    };
    requests.push(request);
    const answered = await answer(request);
    return answered instanceof Response ? answered : Response.json(answered);
  };
  globalThis.fetch = Object.assign(served, { preconnect: own.preconnect });
  return { requests, restore: () => void (globalThis.fetch = own) };
};
