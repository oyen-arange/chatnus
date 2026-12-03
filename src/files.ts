import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { Req, Res, send, corsHeaders } from './http';
import { WORKSPACE, list } from './config';

export const safe = (p: unknown): string | null => {
  const f = path.resolve(WORKSPACE, String(p || ''));
  return f === WORKSPACE || f.startsWith(WORKSPACE + path.sep) ? f : null;
};

export function listFiles() {
  const out: { path: string; size: number; mtime: string }[] = [], skip = new Set(['node_modules', '.git']);
  const walk = (dir: string, depth: number) => {
    if (depth > 10 || out.length >= 5000) return;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (skip.has(e.name) || e.name.startsWith('.nus_run-')) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, depth + 1);
      else if (e.isFile()) { try { const st = fs.statSync(f); out.push({ path: path.relative(WORKSPACE, f).split(path.sep).join('/'), size: st.size, mtime: st.mtime.toISOString() }); } catch { /* hilang */ } }
    }
  };
  walk(WORKSPACE, 0);
  return out.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : 0));
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  pdf: 'application/pdf', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', woff2: 'font/woff2',
};
export const mimeOf = (f: string) => MIME[path.extname(f).slice(1).toLowerCase()] || 'application/octet-stream';

/** Kirim file mentah (unduh). `inline` = tampilkan di browser (untuk file statis frontend). */
export function sendFile(req: Req, res: Res, f: string, inline = false) {
  let st: fs.Stats;
  try { st = fs.statSync(f); } catch { return send(req, res, 404, { error: 'File tidak ditemukan' }); }
  if (!st.isFile()) return send(req, res, 404, { error: 'Bukan file' });
  const ext = path.extname(f).slice(1).toLowerCase();
  const hd: Record<string, string | number> = { ...corsHeaders(req), 'Content-Type': mimeOf(f), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
  if (!inline) hd['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}`;
  const rs = fs.createReadStream(f); rs.on('error', () => res.destroy());
  if (/^(html?|css|js|json|txt|md|csv|svg)$/.test(ext) && st.size > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    hd['Content-Encoding'] = 'gzip'; hd.Vary = 'Accept-Encoding'; res.writeHead(200, hd);
    return rs.pipe(zlib.createGzip({ level: 4 })).pipe(res);
  }
  hd['Content-Length'] = st.size; res.writeHead(200, hd); rs.pipe(res);
}

export function sendWorkspaceFile(req: Req, res: Res, rel: string) {
  const f = rel ? safe(rel) : null;
  if (!f || f === WORKSPACE) return send(req, res, 400, { error: 'Path tidak valid (harus di dalam workspace)' });
  try { // tolak symlink yang keluar dari workspace
    const real = fs.realpathSync(f), root = fs.realpathSync(WORKSPACE);
    if (real !== root && !real.startsWith(root + path.sep)) return send(req, res, 400, { error: 'Path tidak valid (harus di dalam workspace)' });
  } catch { return send(req, res, 404, { error: 'File tidak ditemukan: ' + rel }); }
  sendFile(req, res, f);
}

export function writeFile(d: any) {
  const f = safe(d.path);
  if (!f || f === WORKSPACE) return { code: 400, body: { error: 'Path tidak valid (harus di dalam workspace)' } };
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const buf = d.encoding === 'base64' ? Buffer.from(String(d.content || ''), 'base64') : Buffer.from(String(d.content || ''));
  fs.writeFileSync(f, buf);
  return { code: 200, body: { ok: true, path: path.relative(WORKSPACE, f), bytes: buf.length } };
}

export function chdir(d: any) {
  const from = path.resolve(String(d.from || WORKSPACE));
  const to = path.resolve(from, String(d.to || '.').replace(/^~(?=$|[\\/])/, os.homedir()));
  try { if (fs.statSync(to).isDirectory()) return { code: 200, body: { ok: true, cwd: to } }; } catch { /* tidak ada */ }
  return { code: 404, body: { error: 'Folder tidak ada: ' + to } };
}

const PROXY_ALLOW = ['api.github.com', 'api.vercel.com', 'api.netlify.com', 'api.cloudflare.com'];
export async function proxy(d: any) {
  const u = new URL(d.url);
  if (u.protocol !== 'https:' || !PROXY_ALLOW.includes(u.host)) return { code: 400, body: { error: 'Host tidak diizinkan: ' + u.host } };
  const m = String(d.method || 'GET').toUpperCase(), hd: Record<string, string> = { ...(d.headers || {}) };
  let body: any = d.body;
  if (Array.isArray(d.form)) { // multipart (upload Worker Cloudflare)
    const fd = new FormData();
    for (const f of d.form) f.filename ? fd.append(f.name, new Blob([f.content], { type: f.type || 'text/plain' }), f.filename) : fd.append(f.name, String(f.content));
    body = fd; delete hd['Content-Type']; delete hd['content-type'];
  }
  const r = await fetch(u, { method: m, headers: hd, body: m === 'GET' || m === 'HEAD' ? undefined : body });
  return { code: 200, body: { status: r.status, body: await r.text() } };
}

/** Teruskan permintaan ke server TTS lokal (hindari CORS). Host dibatasi lewat TTS_HOSTS. */
export async function forward(req: Req, res: Res, d: any) {
  const u = new URL(d.url), hosts = list(process.env.TTS_HOSTS || 'localhost:8788,127.0.0.1:8788');
  if (!hosts.includes(u.host)) return send(req, res, 400, { error: 'Host tidak diizinkan: ' + u.host + ' (atur TTS_HOSTS)' });
  const r = await fetch(u, { method: d.method || 'POST', headers: d.headers || { 'Content-Type': 'application/json' }, body: d.body == null ? undefined : typeof d.body === 'string' ? d.body : JSON.stringify(d.body) });
  res.writeHead(r.status, { ...corsHeaders(req), 'Content-Type': r.headers.get('content-type') || 'application/octet-stream' });
  res.end(Buffer.from(await r.arrayBuffer()));
}
