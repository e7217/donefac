import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { COLLABORATION_SCHEMA } from '../../shared/collaboration.js';
import { createApp } from '../../server/app.js';
import { AUTO_CHECKPOINT_INTERVAL_MS, AUTO_CHECKPOINT_SUMMARY } from '../../server/collaboration.js';

type Clock = { now: number };

async function fixture(clock: Clock) {
  const dir = mkdtempSync(join(tmpdir(), 'donefac-auto-checkpoint-'));
  const service = createApp({ identity: 'trusted-header', dataDir: dir, outboundWorker: false, deadlineReminderWorker: false, recurringIssueWorker: false,
    collaborationClock: () => clock.now });
  const server = service.app.listen(0, '127.0.0.1');
  service.attachWebSocket(server);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = async (path: string, method = 'GET', body?: unknown, actorId = 'user-min') => {
    const response = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Actor-Id': actorId },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() as any };
  };
  return {
    base, request,
    close: async () => { service.close(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); },
  };
}

class Peer {
  ws: WebSocket; doc = new Y.Doc(); private queue: any[] = []; private waiters: ((value: any) => boolean)[] = [];
  closed: Promise<void>;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('error', () => {});
    this.ws.on('message', raw => {
      const value = JSON.parse(raw.toString());
      const index = this.waiters.findIndex(waiter => waiter(value));
      if (index < 0) this.queue.push(value); else this.waiters.splice(index, 1);
    });
    this.closed = new Promise(resolve => this.ws.once('close', () => resolve()));
  }
  take(predicate: (value: any) => boolean): Promise<any> {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS message timeout')), 5000);
      this.waiters.push(value => { if (!predicate(value)) return false; clearTimeout(timer); resolve(value); return true; });
    });
  }
  send(value: unknown) { this.ws.send(JSON.stringify(value)); }
}

async function join_(f: Awaited<ReturnType<typeof fixture>>, documentId: string, actorId: string, epoch: string) {
  const peer = new Peer(`${f.base.replace('http:', 'ws:')}/api/collaboration?${new URLSearchParams({ documentId, actorId })}`);
  await once(peer.ws, 'open');
  peer.send({ type: 'hello', epoch, schemaVersion: COLLABORATION_SCHEMA, stateVector: Buffer.from(Y.encodeStateVector(peer.doc)).toString('base64') });
  const welcome = await peer.take(value => value.type === 'welcome');
  Y.applyUpdate(peer.doc, Buffer.from(welcome.update, 'base64'));
  return peer;
}

async function type(peer: Peer, epoch: string, value: string) {
  const before = Y.encodeStateVector(peer.doc);
  const paragraph = peer.doc.getXmlFragment('default').get(0) as Y.XmlElement;
  (paragraph.get(0) as Y.XmlText).insert(0, value);
  const requestId = randomUUID();
  peer.send({ type: 'update', epoch, requestId, update: Buffer.from(Y.encodeStateAsUpdate(peer.doc, before)).toString('base64') });
  return peer.take(message => message.type === 'ack' && message.requestId === requestId);
}

async function collaborative(f: Awaited<ReturnType<typeof fixture>>) {
  const created = await f.request('/documents', 'POST', { projectId: 'project-neo', title: '자동 버전 기록',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '원본' }] }] } });
  assert.equal(created.status, 201);
  const enabled = await f.request(`/documents/${created.data.id}/collaboration/enable`, 'POST', { expectedVersion: created.data.version });
  assert.equal(enabled.status, 200);
  return { id: created.data.id as string, epoch: enabled.data.epoch as string };
}

const autoRevisions = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
  ((await f.request(`/documents/${id}/revisions`)).data as any[]).filter(revision => revision.summary === AUTO_CHECKPOINT_SUMMARY);

async function eventually<T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (accept(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return read();
}

test('the last editor leaving a collaborative document records its edited body once', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id, epoch } = await collaborative(f);
    const writer = await join_(f, id, 'user-min', epoch);
    const reader = await join_(f, id, 'user-seo', epoch);
    const ack = await type(writer, epoch, '편집 ');
    writer.ws.close();
    await writer.closed;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await autoRevisions(f, id)).length, 0, 'another editor is still connected');
    reader.ws.close();
    await reader.closed;
    const revisions = await eventually(() => autoRevisions(f, id), list => list.length > 0);
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].version, ack.document.version);
    assert.equal(revisions[0].plainText, '편집 원본');
    assert.equal(revisions[0].authorId, 'user-min');

    const viewer = await join_(f, id, 'user-seo', epoch);
    viewer.ws.close();
    await viewer.closed;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await autoRevisions(f, id)).length, 1, 'opening without editing records nothing');
  } finally { await f.close(); }
});

test('continuous collaborative editing records a version after the interval', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id, epoch } = await collaborative(f);
    const writer = await join_(f, id, 'user-min', epoch);
    await type(writer, epoch, '첫 ');
    clock.now += AUTO_CHECKPOINT_INTERVAL_MS - 1;
    await type(writer, epoch, '둘 ');
    assert.equal((await autoRevisions(f, id)).length, 0);
    clock.now += 1;
    const ack = await type(writer, epoch, '셋 ');
    const revisions = await autoRevisions(f, id);
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].version, ack.document.version);
    assert.equal(revisions[0].plainText, '셋 둘 첫 원본');
    writer.ws.close();
    await writer.closed;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await autoRevisions(f, id)).length, 1, 'leaving right after a recorded version adds nothing');
  } finally { await f.close(); }
});

const allRevisions = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
  (await f.request(`/documents/${id}/revisions`)).data as any[];

test('title saves while collaborators are connected wait for the automatic version instead of adding revisions', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id, epoch } = await collaborative(f);
    const before = (await allRevisions(f, id)).length;
    const writer = await join_(f, id, 'user-min', epoch);
    let version = (await type(writer, epoch, '편집 ')).document.version;
    for (const title of ['제목 하나', '제목 둘', '제목 셋']) {
      const saved = await f.request(`/documents/${id}`, 'PATCH', { expectedVersion: version, title });
      assert.equal(saved.status, 200);
      version = saved.data.version;
    }
    assert.equal((await allRevisions(f, id)).length, before, 'no revision per title save');
    writer.ws.close();
    await writer.closed;
    const revisions = await eventually(() => autoRevisions(f, id), list => list.length > 0);
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].title, '제목 셋');
    assert.equal(revisions[0].plainText, '편집 원본');
    assert.equal((await allRevisions(f, id)).length, before + 1);
  } finally { await f.close(); }
});

test('a title save with nobody connected still records its own revision', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id } = await collaborative(f);
    const current = (await f.request(`/documents/${id}/collaboration`)).data.document;
    const before = (await allRevisions(f, id)).length;
    const saved = await f.request(`/documents/${id}`, 'PATCH', { expectedVersion: current.version, title: 'API 제목' });
    assert.equal(saved.status, 200);
    const revisions = await allRevisions(f, id);
    assert.equal(revisions.length, before + 1);
    assert.equal(revisions[0].title, 'API 제목');
  } finally { await f.close(); }
});

test('leaving again within the interval records once, when the interval has passed', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id, epoch } = await collaborative(f);
    const first = await join_(f, id, 'user-min', epoch);
    await type(first, epoch, '첫 ');
    first.ws.close();
    await first.closed;
    await eventually(() => autoRevisions(f, id), list => list.length === 1);

    clock.now += AUTO_CHECKPOINT_INTERVAL_MS - 1500;
    const second = await join_(f, id, 'user-min', epoch);
    await type(second, epoch, '둘 ');
    second.ws.close();
    await second.closed;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await autoRevisions(f, id)).length, 1, 'still within ten minutes of the last automatic version');
    const revisions = await eventually(() => autoRevisions(f, id), list => list.length === 2);
    assert.equal(revisions.length, 2);
    assert.equal(revisions[0].plainText, '둘 첫 원본');
  } finally { await f.close(); }
});

test('a title save without a revision can be confirmed again with the same request', async () => {
  const clock = { now: Date.parse('2026-12-08T00:00:00Z') };
  const f = await fixture(clock);
  try {
    const { id, epoch } = await collaborative(f);
    const writer = await join_(f, id, 'user-min', epoch);
    const { version } = (await type(writer, epoch, '편집 ')).document;
    const generation = (await f.request('/workspace')).data.restoreGeneration;
    const body = { expectedVersion: version, title: '확인할 제목', requestId: randomUUID(), expectedRestoreGeneration: generation };
    const saved = await f.request(`/documents/${id}`, 'PATCH', body);
    assert.equal(saved.status, 200);
    const replayed = await f.request(`/documents/${id}`, 'PATCH', body);
    assert.equal(replayed.status, 200);
    assert.equal(replayed.data.title, '확인할 제목');
    assert.equal(replayed.data.version, saved.data.version);
    assert.equal(replayed.data.content.type, 'doc');
    writer.ws.close();
    await writer.closed;
  } finally { await f.close(); }
});
