import { escapeMarkdownText, renderTicketDescriptionMarkdown } from './document-export-markdown.js';
import { readArchiveMarkdown } from './document-markdown-import.js';
import type { IssueDescriptionFormat, RichContent } from './types.js';

export const ISSUE_BODY_NODE_TYPES: readonly string[] = [
  'doc', 'paragraph', 'heading', 'text', 'hardBreak', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
  'blockquote', 'codeBlock', 'horizontalRule', 'table', 'tableRow', 'tableHeader', 'tableCell', 'image',
];
export const ISSUE_BODY_MARK_TYPES: readonly string[] = ['bold', 'italic', 'strike', 'code', 'link'];

/**
 * Absolute addresses are written the way the importer reads them back (`new URL().href`: lower-case host,
 * trailing slash, percent-encoded path), so a link typed or autolinked in the editor round-trips unchanged.
 */
function canonicalHref(href: string): string {
  if (!/^(?:https?|mailto):/iu.test(href)) return href;
  try { return new URL(href).href; } catch { return href; }
}
const links = { href: canonicalHref, reference: () => undefined, embedImages: true };
const inlineAttachmentImage = /^\/api\/attachment(?:s\/[0-9a-f-]{36}\/content|-versions\/[0-9a-f-]{36}\/download)\?inline=1$/;
// Same-site paths the link toolbar accepts (`/…`, e.g. `/#/all/issues?issue=…`) stay links instead of becoming text.
const sameSitePath = /^\/(?![/\\])[^\s\\]*$/u;
const resolveDestination = (destination: string) =>
  inlineAttachmentImage.test(destination) ? { href: destination, imageSrc: destination }
    : sameSitePath.test(destination) ? { href: destination } : undefined;

const nbsp = '\u00a0';
// Spaces and tabs at line edges would turn into code blocks, hard breaks or be dropped, so keep them as visible no-break spaces.
function literalLine(line: string): string {
  const lead = /^[ \t]*/.exec(line)![0];
  const trail = /[ \t]*$/.exec(line.slice(lead.length))![0];
  const body = line.slice(lead.length, line.length - trail.length);
  const pad = (value: string) => value.replace(/\t/g, '    ').replaceAll(' ', nbsp);
  return `${pad(lead)}${escapeMarkdownText(body)}${pad(trail)}`;
}

export function plainTextToIssueMarkdown(text: string): string {
  const blocks: string[] = [];
  let lines: string[] = [];
  let blanks = 0;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) { blanks += 1; continue; }
    if (lines.length && blanks > 0) {
      blocks.push(lines.join('  \n'));
      // Blank lines beyond the first paragraph gap each keep an empty-looking paragraph.
      for (let i = 1; i < blanks; i += 1) blocks.push(nbsp);
      lines = [];
    }
    lines.push(literalLine(line));
    blanks = 0;
  }
  if (lines.length) blocks.push(lines.join('  \n'));
  return blocks.join('\n\n');
}

const sameMarks = (left: RichContent, right: RichContent) => JSON.stringify(left.marks ?? []) === JSON.stringify(right.marks ?? []);

/** Joins neighbouring text runs with the same marks, as the editor does; the importer splits a run at every escape. */
function mergeTextRuns(nodes: RichContent[]): RichContent[] {
  const merged: RichContent[] = [];
  for (const node of nodes) {
    const previous = merged.at(-1);
    if (previous?.type === 'text' && node.type === 'text' && sameMarks(previous, node)) {
      merged[merged.length - 1] = { ...previous, text: `${previous.text ?? ''}${node.text ?? ''}` };
    } else merged.push(node);
  }
  return merged;
}

function normalizeContent(node: RichContent, importing: boolean): RichContent {
  const { attrs, content, ...rest } = node;
  const nextAttrs = importing && attrs && node.type === 'heading'
    ? Object.fromEntries(Object.entries(attrs).filter(([key]) => key !== 'sectionId')) : attrs;
  return { ...rest, ...(nextAttrs ? { attrs: nextAttrs } : {}),
    ...(content ? { content: mergeTextRuns(content).map(child => normalizeContent(child, importing)) } : {}) };
}

export function issueMarkdownToContent(markdown: string, format: IssueDescriptionFormat): RichContent {
  const source = format === 'plain' ? plainTextToIssueMarkdown(markdown) : markdown;
  const { content } = readArchiveMarkdown(source, { keepLeadingTitle: true, resolve: resolveDestination }).build();
  return normalizeContent(content, true);
}

export function issueContentToMarkdown(content: RichContent): string {
  return renderTicketDescriptionMarkdown(normalizeContent(content, false), links);
}

function onlyAllowed(node: RichContent): boolean {
  return ISSUE_BODY_NODE_TYPES.includes(node.type)
    && (node.marks ?? []).every(mark => ISSUE_BODY_MARK_TYPES.includes(mark.type))
    && (node.content ?? []).every(onlyAllowed);
}

export function isIssueMarkdownEditable(markdown: string, format: IssueDescriptionFormat): boolean {
  if (format === 'plain') return true;
  try {
    const content = issueMarkdownToContent(markdown, format);
    return onlyAllowed(content) && issueContentToMarkdown(content) === markdown.trim();
  } catch {
    return false;
  }
}
