import http from 'http';
import path from 'path';
import fs from 'fs';
import { PORT, HOST, TOKEN, WORKSPACE, PUBLIC_DIR, DATA_DIR, isLoopbackBind } from './config';
import { Req, Res, send, readBody, corsHeaders, authed, hostAllowed, originAllowed } from './http';
import * as logs from './logs';
import * as ex from './exec';
import * as gw from './gateway';
import * as quota from './quota';
import * as skills from './skills';
import * as agents from './agents';
import * as files from './files';
import { compress } from './saver';
import { sysInfo } from './system';
import { bootScript } from './boot';

logs.hookConsole();

const err = (e: unknown) => String((e as Error)?.message || e);

/** Layani file statis frontend (public/). Mengembalikan true bila ditangani. */
function serveStatic(req: Req, res: Res, p: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p.replace(/^\/+/, ''));
  const f = path.resolve(PUBLIC_DIR, rel);
  if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return false;
  files.sendFile(req, res, f, true);
  return true;
}

async function api(req: Req, res: Res, p: string, q: URLSearchParams) {
  const J = (c: number, o: unknown) => send(req, res, c, o);
  const m = req.method || 'GET';
  const body: any = m === 'POST' || m === 'PUT' || m === 'DELETE' ? await readBody(req) : {};

  /* ===== Sistem ===== */
  if (p === '/health' || p === '/system') return J(200, sysInfo());

  /* ===== Console Log ===== */
  if (p === '/logs' && m === 'GET') {
    return J(200, { ok: true, boot: logs.BOOT, last: logs.lastId(), logs: logs.since(+(q.get('since') || 0)) });
  }
  if (p === '/logs/stream') { // Server-Sent Events: log live
    res.writeHead(200, { ...corsHeaders(req), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const send1 = (r: logs.LogRow) => res.write(`id: ${r.id}\ndata: ${JSON.stringify(r)}\n\n`);
    logs.since(+(q.get('since') || logs.lastId() - 50)).forEach(send1);
    const un = logs.subscribe(send1), hb = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { un(); clearInterval(hb); });
    return;
  }
  if (p === '/logs/clear') { logs.clearLogs(); return J(200, { ok: true }); }

  /* ===== Terminal / eksekusi ===== */
  if (p === '/exec' || p === '/exec/start' || p === '/run') {
    const cmd = String(body.cmd || '');
    const why = ex.guard(p === '/run' ? '' : cmd);   // /run: hanya cek NUS_ALLOW_EXEC
    if (why) return J(403, { error: why, blocked: true });
    if (p === '/exec') { logs.clog('I', 'exec', '$ ' + cmd.slice(0, 200)); return J(200, await ex.execOnce(cmd, body.cwd)); }
    if (p === '/run') return (r => J('error' in r ? 400 : 200, r))(await ex.runCode(String(body.lang), String(body.code || '')));
    return J(200, { job: ex.startJob({ ...body, cmd }).id });
  }
  if (p === '/exec/poll' || p === '/exec/cancel' || p === '/exec/input') {
    const j = ex.JOBS.get(String(body.job || ''));
    if (!j) return J(404, { error: p === '/exec/input' ? 'Job tidak aktif' : 'Job tidak ditemukan' });
    if (p === '/exec/cancel') ex.cancelJob(j);
    if (p === '/exec/input') { if (j.done) return J(404, { error: 'Job tidak aktif' }); ex.writeJob(j, String(body.data ?? '')); return J(200, { ok: true }); }
    return J(200, ex.pollView(j));
  }
  if (p === '/jobs') return J(200, q.get('history') ? { jobs: ex.history(+(q.get('limit') || 100)) } : { jobs: [...ex.JOBS.values()].map(ex.jobView) });
  if (p === '/cwd') { const r = files.chdir(body); return J(r.code, r.body); }

  /* ===== Berkas workspace ===== */
  if (p === '/files' && m === 'GET') return J(200, { ok: true, files: files.listFiles() });
  if (p === '/file' && m === 'GET') return files.sendWorkspaceFile(req, res, q.get('path') || '');
  if (p === '/write') { const r = files.writeFile(body); return J(r.code, r.body); }
  if (p === '/proxy') { const r = await files.proxy(body); return J(r.code, r.body); }
  if (p === '/fwd') return files.forward(req, res, body);

  /* ===== Endpoint & Key, Combo, Quota, Token Saver ===== */
  if (p === '/nus/sync' && m === 'POST') { gw.sync(body); return J(200, { ok: true }); }
  if (p === '/nus/status') return J(200, quota.status());
  if (p === '/quota') return J(200, { ok: true, today: quota.status().use, days: quota.history(+(q.get('days') || 14)) });
  if (p === '/saver/compress' && m === 'POST') {
    const t = String(body.text ?? ''), o = compress(t, +body.max || undefined);
    return J(200, { ok: true, text: o, before: t.length, after: o.length });
  }

  /* ===== Skill ===== */
  if (p === '/skills') {
    if (m === 'GET') return J(200, { ok: true, ...skills.getAll() });
    if (m === 'PUT') return J(200, { ok: true, ...skills.replaceAll(body.items) });
    if (m === 'POST') { try { return J(200, { ok: true, skill: skills.upsert(body) }); } catch (e) { return J(400, { error: err(e) }); } }
    if (m === 'DELETE') return skills.remove(String(body.id || q.get('id') || '')) ? J(200, { ok: true }) : J(404, { error: 'Skill tidak ditemukan' });
  }
  if (p === '/skills/prompt') return J(200, { ok: true, prompt: skills.promptFor(q.get('ids') ? q.get('ids')!.split(',') : undefined) });
  if (p === '/skills/run' && m === 'POST') {
    const r = skills.run(String(body.id || ''), body.input);
    return 'error' in r ? J(r.code, { error: r.error }) : J(200, { job: r.job.id });
  }

  /* ===== Install AI Agent / CLI sesuai lingkungan ===== */
  if (p === '/agents' && m === 'GET') return J(200, { ok: true, env: sysInfo().env, agents: await agents.listPlans() });
  if (p === '/agents/plan') {
    const pl = await agents.plan(String(q.get('id') || ''));
    return pl ? J(200, { ok: true, ...pl }) : J(404, { error: 'Agent tidak dikenal' });
  }
  if (p === '/agents/install' && m === 'POST') {
    const pl = await agents.plan(String(body.id || ''));
    if (!pl) return J(404, { error: 'Agent tidak dikenal' });
    if (!pl.supported) return J(422, { error: pl.reason || 'Prasyarat belum terpasang: ' + pl.needs.filter(n => !n.ok).map(n => `${n.tool} (${n.hint})`).join('; '), plan: pl });
    if (body.dry || !body.confirm) return J(200, { ok: true, dry: true, plan: pl, note: 'Kirim {"confirm":true} untuk menjalankan.' });
    const why = ex.guard(pl.command);
    if (why) return J(403, { error: why });
    const j = ex.startJob({ cmd: pl.command, src: 'agent-install:' + pl.id });
    return J(200, { ok: true, job: j.id, plan: pl });
  }

  J(404, { error: 'Endpoint tidak ada' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://x'), p = url.pathname;
    if (!hostAllowed(req)) return send(req, res, 421, { error: 'Host tidak diizinkan (set NUS_ALLOWED_HOSTS)' });

    if (req.method === 'OPTIONS') {
      if (!p.startsWith('/v1/') && !originAllowed(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(204, corsHeaders(req, p.startsWith('/v1/'))); return res.end();
    }
    if (p === '/ping') return send(req, res, 200, { ok: true, name: 'ChatNUS Bridge' });
    if (p === '/nus-boot.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return void res.end(bootScript(req));
    }
    if (p.startsWith('/v1/')) return await gw.handleV1(req, res, p);
    if (serveStatic(req, res, p)) return;

    // Semua endpoint lain: wajib token + origin yang diizinkan
    if (!originAllowed(req)) return send(req, res, 403, { error: 'Origin tidak diizinkan (set NUS_ORIGINS)' });
    if (!authed(req, p === '/logs/stream' ? url.searchParams : undefined)) return send(req, res, 401, { error: 'Token salah atau kosong' });
    if (p !== '/logs' && p !== '/health' && p !== '/exec/poll' && p !== '/jobs' && p !== '/nus/status') logs.clog('I', 'http', `${req.method} ${p}`);
    await api(req, res, p, url.searchParams);
  } catch (e) {
    if (!res.headersSent) send(req, res, 500, { error: err(e) }); else res.end();
  }
});

const shutdown = () => { ex.killAll(); server.close(); setTimeout(() => process.exit(0), 300).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.on('error', e => {
  console.error((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${PORT} sudah dipakai. Jalankan dengan PORT=8788 npm start` : err(e));
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const s = sysInfo(), shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`ChatNUS aktif di http://${shown}:${PORT}  (${s.env}, ${path.basename(s.shell)}, node ${s.node})`);
  console.log(`Workspace: ${WORKSPACE}`);
  console.log(`Data     : ${DATA_DIR}`);
  console.log(`Token    : ${TOKEN.slice(0, 8)}…  (lengkap: npm run token)`);
  if (!isLoopbackBind) console.warn('PERINGATAN: server terbuka ke jaringan. Terminal bisa menjalankan perintah shell, gunakan HTTPS/reverse proxy dan token kuat.');
});
