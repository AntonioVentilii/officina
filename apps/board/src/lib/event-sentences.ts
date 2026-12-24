/** What an event carries, as the API sends it: each event type has its own fields. */
export type Payload = Readonly<Record<string, unknown>>;

/**
 * The timeline's sentence for each event type one feature owns, read after the actor's name; null
 * when that event says nothing of its own.
 */
export type Sentences = Readonly<Record<string, (payload: Payload) => string | null>>;
