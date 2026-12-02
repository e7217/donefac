import { escapeMarkdownText, renderTicketDescriptionMarkdown } from './document-export-markdown.js';
import { readArchiveMarkdown } from './document-markdown-import.js';
import type { IssueDescriptionFormat, RichContent } from './types.js';

export const ISSUE_BODY_NODE_TYPES: readonly string[] = [
  'doc', 'paragraph', 'heading', 'text', 'hardBreak', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
  'blockquote', 'codeBlock', 'horizontalRule', 'table', 'tableRow', 'tableHeader', 'tableCell', 'image',
];
export const ISSUE_BODY_MARK_TYPES: readonly string[] = ['bold', 'italic', 'strike', 'code', 'link'];

const links = { href: (href: string) => href, reference: () => undefined, embedImages: true };
const inlineAttachmentImage = /^\/api\/attachment(?:s\/[0-9a-f-]{36}\/content|-versions\/[0-9a-f-]{36}\/download)\?inline=1$/;
const resolveDestination = (destination: string) =>
  inlineAttachmentImage.test(destination) ? { href: destination, imageSrc: destination } : undefined;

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

function stripSectionIds(node: RichContent): RichContent {
  const { attrs, content, ...rest } = node;
  const nextAttrs = attrs && node.type === 'heading' ? Object.fromEntries(Object.entries(attrs).filter(([key]) => key !== 'sectionId')) : attrs;
  return { ...rest, ...(nextAttrs ? { attrs: nextAttrs } : {}), ...(content ? { content: content.map(stripSectionIds) } : {}) };
}

export function issueMarkdownToContent(markdown: string, format: IssueDescriptionFormat): RichContent {
  const source = format === 'plain' ? plainTextToIssueMarkdown(markdown) : markdown;
  const { content } = readArchiveMarkdown(source, { keepLeadingTitle: true, resolve: resolveDestination }).build();
  return stripSectionIds(content);
}

export function issueContentToMarkdown(content: RichContent): string {
  return renderTicketDescriptionMarkdown(content, links);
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
