/**
 * Helpers for Atlassian Document Format (ADF), the rich-text format Jira
 * uses for descriptions and multi-line custom fields.
 */

/** Flatten an ADF node (or plain string) to text. */
export function adfToText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (typeof node !== 'object') return String(node);
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return node.attrs?.text ?? '';
  if (node.type === 'emoji') return node.attrs?.shortName ?? '';
  if (node.type === 'inlineCard' || node.type === 'blockCard') return node.attrs?.url ?? '';
  const children = Array.isArray(node.content) ? node.content.map(adfToText) : [];
  const blockTypes = new Set(['paragraph', 'heading', 'listItem', 'tableRow', 'codeBlock', 'blockquote', 'rule']);
  const joined = children.join(node.type === 'tableRow' ? ' | ' : '');
  return blockTypes.has(node.type) ? `${joined}\n` : joined;
}

const PLACEHOLDER = /^(n\/?a|none|tbd|tbc|todo|to do|to be (decided|confirmed|done)|-+|\?+|\.+|x+|pending|nil|null|not applicable)$/i;

/** True when the text says something, rather than being a template placeholder. */
export function isMeaningful(text, minLength = 12) {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  if (cleaned.length < minLength) return false;
  return !PLACEHOLDER.test(cleaned);
}

/**
 * Split a description into sections keyed by heading.
 *
 * Recognises ADF headings, and paragraphs that are a single bold run or end
 * with a colon ("Rollback plan:"), because many teams write templates that way.
 *
 * @returns {{title: string, text: string}[]}
 */
export function extractSections(description) {
  if (!description) return [];
  if (typeof description === 'string') return sectionsFromPlainText(description);
  const blocks = flattenBlocks(Array.isArray(description.content) ? description.content : []);
  const sections = [];
  let current = null;
  for (const block of blocks) {
    const title = headingTitle(block);
    if (title !== null) {
      current = { title, text: '' };
      sections.push(current);
      const inline = inlineBodyAfterLabel(block);
      if (inline) current.text += `${inline}\n`;
    } else if (current) {
      current.text += adfToText(block);
    }
  }
  return sections.map((s) => ({ title: s.title, text: s.text.trim() }));
}

const CONTAINERS = new Set(['panel', 'expand', 'nestedExpand', 'layoutSection', 'layoutColumn', 'table', 'tableRow', 'tableCell', 'tableHeader', 'blockquote']);

/** Templates often live inside panels, expands, layouts or tables; look through them. */
function flattenBlocks(blocks, depth = 0) {
  const out = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const isContainer = CONTAINERS.has(block.type);
    if (isContainer && block.type === 'expand' && block.attrs?.title) {
      out.push({ type: 'heading', content: [{ type: 'text', text: String(block.attrs.title) }] });
    }
    if (isContainer && Array.isArray(block.content) && depth < 6) {
      // A table header cell acts as the heading for the cell that follows it.
      if (block.type === 'tableHeader') out.push({ type: 'heading', content: [{ type: 'text', text: adfToText(block).trim() }] });
      else out.push(...flattenBlocks(block.content, depth + 1));
    } else {
      out.push(block);
    }
  }
  return out;
}

function headingTitle(block) {
  if (!block || typeof block !== 'object') return null;
  if (block.type === 'heading') return adfToText(block).trim().replace(/:$/, '');
  if (block.type !== 'paragraph' || !Array.isArray(block.content) || block.content.length === 0) return null;
  const first = block.content[0];
  const firstIsBold = first.type === 'text' && (first.marks ?? []).some((m) => m.type === 'strong');
  const text = adfToText(block).trim();
  if (firstIsBold) {
    // "**Rollback plan:** restore…" and a paragraph that is only a bold label
    // are headings. "**Low** because…" is emphasis inside body text.
    const label = (first.text ?? '').trim();
    const wholeParagraph = block.content.length === 1;
    const rest = block.content.slice(1).map(adfToText).join('');
    const labelled = /:$/.test(label) || /^\s*[:–-]/.test(rest);
    if (label.length > 0 && label.length <= 60 && (wholeParagraph || labelled)) return label.replace(/:$/, '').trim();
  }
  if (/^[A-Za-z][A-Za-z /&-]{2,50}:$/.test(text)) return text.slice(0, -1).trim();
  return null;
}

/** Text that follows a bold label inside the same paragraph ("**Risk:** low because…"). */
function inlineBodyAfterLabel(block) {
  if (block.type !== 'paragraph' || !Array.isArray(block.content)) return '';
  return block.content.slice(1).map(adfToText).join('').replace(/^[\s:–-]+/, '').trim();
}

function sectionsFromPlainText(text) {
  const sections = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const heading = /^(?:#{1,6}\s*|h[1-6]\.\s*)(.+)$/.exec(line) ?? /^\*{1,2}([^*]{3,60})\*{1,2}:?$/.exec(line);
    const labelled = /^([A-Za-z][A-Za-z /&-]{2,50}):\s*(.*)$/.exec(line);
    if (heading) {
      current = { title: heading[1].replace(/:$/, '').trim(), text: '' };
      sections.push(current);
    } else if (labelled) {
      current = { title: labelled[1].trim(), text: labelled[2] ? `${labelled[2]}\n` : '' };
      sections.push(current);
    } else if (current) {
      current.text += `${rawLine}\n`;
    }
  }
  return sections.map((s) => ({ title: s.title, text: s.text.trim() }));
}

/** First section whose title matches, or null. */
export function findSection(sections, pattern) {
  return sections.find((s) => pattern.test(s.title)) ?? null;
}
