import http from 'http';
import crypto from 'crypto';
import { TOKEN, EXTRA_ORIGINS, EXTRA_HOSTS, isLoopbackBind } from './config';

export type Req = http.IncomingMessage;
export type Res = http.ServerResponse;

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/i;

export const hostname = (hostHeader = '') => hostHeader.replace(/:\d+$/, '').toLowerCase();

/** Origin yang boleh memanggil API dari browser: same-origin, loopback, atau daftar NUS_ORIGINS. */
export function originAllowed(req: Req): boolean {
  const o = req.headers.origin;
  if (!o) return true; // curl, CLI, request same-origin tanpa header Origin
  if (EXTRA_ORIGINS.includes('*') || EXTRA_ORIGINS.includes(o)) return true;
  try {
    const u = new URL(o);
    return LOOPBACK.test(u.hostname) || u.host === req.headers.host;
  } catch { return false; }
}

/** Anti DNS-rebinding: bila server hanya di loopback, header Host harus loopback / terdaftar. */
export function hostAllowed(req: Req): boolean {
  if (!isLoopbackBind) return true;
  const h = hostname(req.headers.host);
  return LOOPBACK.test(h) || EXTRA_HOSTS.includes(h);
}

export function isLoopbackClient(req: Req): boolean {
  const a = req.socket.remoteAddress || '';
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') &&
    !req.headers['x-forwarded-for'] && !req.headers.forwarded;
}

export function safeEq(a: string, b: string): boolean {
  const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

export function authed(req: Req, query?: URLSearchParams): boolean {
  const h = String(req.headers.authorization || '');
  const t = h.startsWith('Bearer ') ? h.slice(7) : (query?.get('token') || '');
  return !!t && safeEq(t, TOKEN);
}

export function corsHeaders(req: Req, open = false): Record<string, string> {
  const o = req.headers.origin;
  const h: Record<string, string> = {
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Nus-Skills',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length, X-Nus-Model',
    Vary: 'Origin',
  };
  if (open) h['Access-Control-Allow-Origin'] = '*';          // /v1: dilindungi API key gateway
  else if (o && originAllowed(req)) h['Access-Control-Allow-Origin'] = o;
  return h;
}

export function send(req: Req, res: Res, code: number, obj: unknown, open = false) {
  res.writeHead(code, {
    ...corsHeaders(req, open),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(obj));
}

export function readBody<T = any>(req: Req, limit = 30e6): Promise<T> {
  return new Promise(ok => {
    const chunks: Buffer[] = []; let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) req.destroy(); else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { ok({} as T); } });
    req.on('error', () => ok({} as T));
  });
}
