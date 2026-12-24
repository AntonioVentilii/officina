import { JSDOM } from 'jsdom';

/**
 * A jsdom window set as the global `window`, so DOMPurify binds to it when it is first imported.
 * Import what uses DOMPurify only after calling this. It has an address, since a page without one
 * is refused its storage.
 */
export const installWindow = () => {
  const { window } = new JSDOM('', { url: 'http://localhost/' });
  Object.assign(globalThis, { window });
  return window;
};
