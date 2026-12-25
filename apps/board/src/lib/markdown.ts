import DOMPurify from 'dompurify';
import { marked } from 'marked';

/** Agent-written text is data: rendered as Markdown, then sanitized before the board draws it. */
export const renderMarkdown = (source: string): string =>
  DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true, breaks: false }), {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'],
    // Neither looks nor names of the board's own: a text is drawn only by the rules of `Markdown`.
    FORBID_ATTR: ['style', 'class', 'id']
  });
