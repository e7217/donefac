import assert from 'node:assert/strict';
import test from 'node:test';
import { documentPlainText } from '../../shared/document-plain-text.js';
import {
  isIssueMarkdownEditable, issueContentToMarkdown, issueMarkdownToContent, plainTextToIssueMarkdown,
} from '../../shared/issue-description-markdown.js';

test('plain text round-trips literally', () => {
  const plain = '*강조 아님*\n# 제목 아님\n1. 목록 아님\n<b>태그</b>';
  const markdown = plainTextToIssueMarkdown(plain);
  const content = issueMarkdownToContent(plain, 'plain');
  assert.equal(issueContentToMarkdown(content), markdown);
  assert.equal(documentPlainText(content).replace(/\n+/g, '\n').trim(), plain);
});
test('plain text keeps indentation, trailing spaces and blank lines', () => {
  const visible = (value: string) => value.replaceAll('\u00a0', ' ');
  for (const plain of ['intro\n\n    indented code\n    more', '  lead space\n\ttab', 'trail  \nnext', 'a\n\n\n\nb']) {
    const content = issueMarkdownToContent(plain, 'plain');
    assert.equal(content.content?.some(node => node.type === 'codeBlock'), false);
    assert.equal(issueContentToMarkdown(content), plainTextToIssueMarkdown(plain));
    const lines = (value: string) => visible(value).split('\n').filter(line => line.trim());
    assert.deepEqual(lines(documentPlainText(content)), lines(plain.replaceAll('\t', '    ')));
  }
});
test('three or more newlines keep their blank lines as empty paragraphs', () => {
  assert.equal(issueMarkdownToContent('a\n\n\n\nb', 'plain').content?.length, 4);
});
test('canonical markdown round-trips unchanged', () => {
  for (const md of ['# 제목\n\n본문 **굵게** *기울임* ~~취소~~ `코드` [링크](https://example.invalid/)',
    '- 하나\n- 둘\n\n1. 첫째\n1. 둘째', '- [ ] 할 일\n- [x] 끝남', '> 인용', '```ts\nconst a = 1;\n```', '---',
    '| 가 | 나 |\n| --- | --- |\n| 1 | 2 |', '![그림](/api/attachments/00000000-0000-4000-8000-000000000000/content?inline=1)']) {
    assert.equal(issueContentToMarkdown(issueMarkdownToContent(md, 'markdown')), md);
    assert.equal(isIssueMarkdownEditable(md, 'markdown'), true);
  }
});
test('leading H1 stays in the body', () => {
  assert.equal(issueMarkdownToContent('# 제목\n\n본문', 'markdown').content?.[0]?.type, 'heading');
});
test('non-canonical markdown is not editable in the rich editor', () => {
  for (const md of ['* 별표 목록', '<details><summary>a</summary>b</details>', '각주[^1]\n\n[^1]: 설명', '제목\n===']) {
    assert.equal(isIssueMarkdownEditable(md, 'markdown'), false);
  }
});
test('plain descriptions are always editable', () => {
  assert.equal(isIssueMarkdownEditable('* 그대로', 'plain'), true);
});
test('adjacent lists stay separate lists through Markdown', () => {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const items = (type: 'listItem' | 'taskItem', texts: string[]) => texts.map(text =>
    type === 'taskItem' ? { type, attrs: { checked: text === '끝남' }, content: [paragraph(text)] } : { type, content: [paragraph(text)] });
  const bullet = (...texts: string[]) => ({ type: 'bulletList', content: items('listItem', texts) });
  const ordered = (...texts: string[]) => ({ type: 'orderedList', attrs: { start: 1 }, content: items('listItem', texts) });
  const task = (...texts: string[]) => ({ type: 'taskList', content: items('taskItem', texts) });
  const cases = [
    { name: 'bullet → task', blocks: [bullet('항목'), task('할 일')], markdown: '- 항목\n\n* [ ] 할 일' },
    { name: 'task → bullet', blocks: [task('끝남'), bullet('항목')], markdown: '- [x] 끝남\n\n* 항목' },
    { name: 'bullet → bullet', blocks: [bullet('하나'), bullet('둘')], markdown: '- 하나\n\n* 둘' },
    { name: 'ordered → ordered', blocks: [ordered('첫째', '둘째'), ordered('셋째')], markdown: '1. 첫째\n1. 둘째\n\n1) 셋째' },
    { name: 'three bullet lists', blocks: [bullet('a'), bullet('b'), bullet('c')], markdown: '- a\n\n* b\n\n- c' },
  ];
  for (const { name, blocks, markdown } of cases) {
    const content = { type: 'doc', content: blocks };
    assert.equal(issueContentToMarkdown(content), markdown, name);
    assert.deepEqual(issueMarkdownToContent(markdown, 'markdown'), content, name);
    assert.equal(isIssueMarkdownEditable(markdown, 'markdown'), true, name);
  }
  // A lone list keeps the canonical marker, so other bullet characters still open in source mode.
  assert.equal(isIssueMarkdownEditable('* 별표 목록', 'markdown'), false);
});
