import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RequestHandler } from 'express';

/**
 * The team HTTPS address of a pilot behind a reverse proxy. Personal sign-in
 * (server/identity.ts) authenticates each member; this guard only keeps requests
 * on the configured host and rejects state changes sent from another origin.
 */
export interface PilotAccess {
  origin: string;
  middleware: RequestHandler;
  authorizeUpgrade(request: IncomingMessage, socket: Duplex): { status: 403 | 421 } | null;
  close(): void;
}

function publicOrigin(value: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error('DONEFAC_PILOT_ORIGIN에는 팀 접속 HTTPS 주소를 지정해 주세요.'); }
  if (!/^https:\/\//i.test(value) || url.protocol !== 'https:' || url.pathname !== '/' ||
      url.username || url.password || value.includes('?') || value.includes('#')) {
    throw new Error('DONEFAC_PILOT_ORIGIN에는 경로와 자격 증명이 없는 HTTPS 주소를 지정해 주세요.');
  }
  return url;
}

export function createPilotAccess(env: NodeJS.ProcessEnv = process.env): PilotAccess | null {
  const { DONEFAC_PILOT_ORIGIN: originSetting, DONEFAC_PILOT_ACCESS_FILE: legacyAccessFile } = env;
  if (legacyAccessFile !== undefined) {
    console.warn('DONEFAC_PILOT_ACCESS_FILE은 더 이상 사용하지 않습니다. 팀원은 각자의 계정으로 로그인합니다.');
  }
  if (originSetting === undefined) return null;
  const origin = publicOrigin(originSetting);
  const isHost = (request: IncomingMessage) =>
    request.headersDistinct.host?.length === 1 && request.headers.host?.toLowerCase() === origin.host.toLowerCase();

  const middleware: RequestHandler = (request, response, next) => {
    if (!isHost(request)) {
      response.set('Cache-Control', 'no-store').status(421).json({ error: '설정된 팀 접속 주소에서 열어 주세요.' });
      return;
    }
    const path = request.url.split('?')[0];
    // Bearer API keys and signed GitLab webhooks come from other programs, not this page.
    const external = path === '/api/v1' || path.startsWith('/api/v1/') ||
      (path === '/api/integrations/gitlab/webhook' && request.method === 'POST');
    const reading = request.method === 'GET' || request.method === 'HEAD';
    if (!external && !reading && request.headers.origin !== origin.origin) {
      response.set('Cache-Control', 'no-store').status(403).json({ error: '같은 팀 접속 주소에서 요청해 주세요.' });
      return;
    }
    if (path.startsWith('/api/')) response.set('Cache-Control', 'no-store');
    next();
  };

  return {
    origin: origin.origin,
    middleware,
    authorizeUpgrade(request) {
      if (!isHost(request)) return { status: 421 };
      if (request.headers.origin !== origin.origin) return { status: 403 };
      return null;
    },
    close() {},
  };
}
