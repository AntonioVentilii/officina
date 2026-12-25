import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const OWN_ADDRESS = /^(https?|mailto):/i;

/**
 * A task list keeps its marks as text: the sanitizer drops the checkboxes, as it drops any input. So
 * does a link with no address of its own keep its words: a plan's relative links are for GitHub, and
 * would open a page the board does not have.
 */
const marked = new Marked({
  renderer: {
    checkbox: ({ checked }) => (checked ? '\u2611 ' : '\u2610 '),
    link({ href, tokens }) {
      return OWN_ADDRESS.test(href) ? false : this.parser.parseInline(tokens);
    }
  }
});

/**
 * Agent-written text is data: rendered as Markdown, then sanitized before the board draws it.
 * `typed` is for what a person typed in a plain box, where Enter starts a new line; elsewhere a
 * single line break is a space, since agents may wrap their lines.
 */
export const renderMarkdown = (source: string, { typed = false } = {}): string =>
  DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true, breaks: typed }), {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'],
    FORBID_ATTR: ['style']
  });
