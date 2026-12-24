import DOMPurify from 'dompurify';
import { Marked } from 'marked';

/** A task list keeps its marks as text: the sanitizer drops the checkboxes, as it drops any input. */
const marked = new Marked({
  renderer: { checkbox: ({ checked }) => (checked ? '\u2611 ' : '\u2610 ') }
});

/** Agent-written text is data: rendered as Markdown, then sanitized before the board draws it. */
export const renderMarkdown = (source: string): string =>
  DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true, breaks: false }), {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'],
    FORBID_ATTR: ['style']
  });
