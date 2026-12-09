import type { DocRevision } from './types.js';

const seoulParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
});

/**
 * When a revision was saved, in Seoul time (e.g. "12월 9일 오후 3:12").
 * Revisions are told apart by time and author, like Notion, Plane and Docmost: the document
 * version is an internal concurrency counter that rises with every collaborative update.
 * Built from numbers so the server and every browser render the same words.
 */
export function formatRevisionTime(iso: string): string {
  const part = Object.fromEntries(seoulParts.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  const hour = Number(part.hour) % 24;
  return `${Number(part.month)}월 ${Number(part.day)}일 ${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${part.minute}`;
}

export function documentRevisionLabel(revision: Pick<DocRevision, 'createdAt' | 'confluenceSourceVersion'>): string {
  return revision.confluenceSourceVersion == null
    ? `${formatRevisionTime(revision.createdAt)} 버전`
    : `Confluence 원본 버전 ${revision.confluenceSourceVersion}`;
}
