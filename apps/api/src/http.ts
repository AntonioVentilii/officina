import { z } from 'zod';

/** A request a route refuses, with the status and the words it answers. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/**
 * State-changing requests must carry this header. Browsers only send custom headers cross-origin
 * after a CORS preflight, which this API never grants, so another site cannot forge a request.
 */
const REQUEST_HEADER = 'x-officina-request';

/** Refuses a write without the header. */
export const mutation = (request: Request) => {
  if (request.headers.get(REQUEST_HEADER) !== '1')
    throw new HttpError(403, 'missing request header');
};

export const taskNumber = (raw: string) => {
  const number = Number(raw);
  if (!Number.isInteger(number) || number < 1) throw new HttpError(404, 'task not found');
  return number;
};

/** The longest path or parameter taken from an address, far above any this site or a client writes. */
export const ADDRESS_PART_MAX = 4_000;

const uuid = z.uuid();

/** The id a path names, refused as not found when it is not one: `what` says of what. */
export const pathId = (raw: string, what: string): string => {
  const id = uuid.safeParse(raw);
  if (!id.success) throw new HttpError(404, `${what} not found`);
  return id.data;
};

/** The body as its schema reads it, or a 400 that says what is wrong with it. */
export const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new HttpError(400, parsed.error.issues.map((issue) => issue.message).join('; '));
  return parsed.data;
};
