// Smoke test: menyalakan server (butuh `npm run build` dulu) + provider palsu, lalu menguji tiap fitur.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nus-test-'));
const PORT = 18000 + Math.floor(Math.random() * 1000), MOCK = PORT + 1000, TOKEN = 'test-token-0123456789abcdef';
const B = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { c ? pass++ : fail++; console.log(`${c ? '✓' : '✗'} ${name}${c || !extra ? '' : '  → ' + extra}`); };
const H = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };
const call = async (p, o = {}, auth = true) => {
  const r = await fetch(B + p, { ...o, headers: { ...(auth ? H : { 'Content-Type': 'application/json' }), ...(o.headers || {}) }, body: o.body && typeof o.body !== 'string' ? JSON.stringify(o.body) : o.body });
  let j = null; const t = await r.text(); try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j, r };
};
const post = (p, body, h) => call(p, { method: 'POST', body, headers: h });

// provider palsu: model "bad" selalu 500, "good" membalas + usage; stream=true -> SSE
let hits = [];
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const d = JSON.parse(b || '{}'); hits.push({ model: d.model, key: req.headers.authorization, sys: (d.messages || []).find(m => m.role === 'system')?.content });
    if (d.model === 'bad') { res.writeHead(500); return res.end('boom'); }
    if (d.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hai"}}]}\n\n');
      res.write('data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}\n\n');
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'halo' } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
  });
}).listen(MOCK, '127.0.0.1');

const srv = spawn(process.execPath, [path.join(root, 'dist', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', NUS_TOKEN: TOKEN, NUS_DATA: path.join(tmp, 'data'), NUS_WORKSPACE: path.join(tmp, 'ws') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvOut = ''; srv.stdout.on('data', c => srvOut += c); srv.stderr.on('data', c => srvOut += c);
for (let i = 0; i < 50; i++) { try { await fetch(B + '/ping'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

try {
  // --- keamanan dasar ---
  ok((await call('/ping', {}, false)).s === 200, 'ping publik');
  ok((await call('/health', {}, false)).s === 401, 'tanpa token → 401');
  ok((await call('/health', { headers: { Authorization: 'Bearer salah' } }, false)).s === 401, 'token salah → 401');
  ok((await call('/health', { headers: { Origin: 'https://jahat.example' } })).s === 403, 'Origin asing ditolak');
  const rawStatus = (host) => new Promise(res => http.get({ host: '127.0.0.1', port: PORT, path: '/health', headers: { Host: host, Authorization: 'Bearer ' + TOKEN } }, r => { r.resume(); res(r.statusCode); }));
  ok(await rawStatus('jahat.example') === 421, 'Host asing (DNS rebinding) ditolak');
  ok(await rawStatus('localhost:' + PORT) === 200, 'Host localhost diterima');
  const idx = await call('/', {}, false);
  ok(idx.s === 200 && String(idx.j).includes('/nus-boot.js'), 'index.html dilayani + memuat /nus-boot.js');
  const boot1 = await call('/nus-boot.js', { headers: { 'Sec-Fetch-Site': 'same-origin' } }, false);
  ok(String(boot1.j).includes(TOKEN), 'boot: token disuntik untuk same-origin');
  const boot2 = await call('/nus-boot.js', { headers: { 'Sec-Fetch-Site': 'cross-site' } }, false);
  ok(!String(boot2.j).includes(TOKEN), 'boot: token TIDAK bocor ke situs lain');
  ok(!String((await call('/nus-boot.js', {}, false)).j).includes(TOKEN), 'boot: token tidak bocor tanpa Sec-Fetch-Site');

  // --- sistem & terminal ---
  const hl = (await call('/health')).j;
  ok(hl.ok && hl.platform && hl.shell && ['windows', 'macos', 'linux', 'termux'].includes(hl.env), 'health: deteksi lingkungan', JSON.stringify(hl).slice(0, 120));
  const e1 = (await post('/exec', { cmd: 'echo halo-nus' })).j;
  ok(/halo-nus/.test(e1.stdout) && e1.code === 0, '/exec');
  const blocked = await post('/exec/start', { cmd: 'rm -rf /' });
  ok(blocked.s === 403 && blocked.j.blocked, 'pengaman: rm -rf / diblokir');
  ok((await post('/exec', { cmd: 'rm -rf ./tmp-aman-' + Date.now() })).s === 200, 'pengaman: rm -rf folder biasa lolos');
  const st = (await post('/exec/start', { cmd: 'echo satu && sleep 0.3 && echo dua', src: 'tes' })).j;
  let pl; for (let i = 0; i < 30; i++) { pl = (await post('/exec/poll', { job: st.job })).j; if (pl.done) break; await new Promise(r => setTimeout(r, 150)); }
  ok(pl.done && /satu/.test(pl.stdout) && /dua/.test(pl.stdout), 'job latar belakang start → poll');
  const cj = (await post('/exec/start', { cmd: 'sleep 20' })).j; await post('/exec/cancel', { job: cj.job });
  await new Promise(r => setTimeout(r, 300));
  ok((await post('/exec/poll', { job: cj.job })).j.done === true, 'job bisa dibatalkan');
  const ij = (await post('/exec/start', { cmd: 'read x; echo got-$x' })).j; await post('/exec/input', { job: ij.job, data: 'abc\n' });
  await new Promise(r => setTimeout(r, 400));
  ok(/got-abc/.test((await post('/exec/poll', { job: ij.job })).j.stdout), 'stdin ke proses (/exec/input)');
  ok(/42/.test((await post('/run', { lang: 'js', code: 'console.log(6*7)' })).j.output), '/run kode JS');
  ok((await call('/jobs?history=1')).j.jobs.length > 0, 'riwayat proses tersimpan');
  await post('/write', { path: 'sub/a.txt', content: 'isi' });
  ok((await call('/files')).j.files.some(f => f.path === 'sub/a.txt'), '/write + /files');
  ok((await call('/file?path=sub/a.txt')).j === 'isi', '/file unduh');
  ok((await call('/file?path=../../etc/passwd')).s === 400, '/file tolak path traversal');

  // --- Console Log ---
  const lg = (await call('/logs')).j;
  ok(lg.ok && lg.logs.some(l => l.tag.startsWith('job:')) && lg.logs.some(l => /satu/.test(l.msg)), 'Console Log memuat output job');
  const ac = new AbortController(), sse = await fetch(`${B}/logs/stream?token=${TOKEN}&since=0`, { signal: ac.signal });
  const rd = sse.body.getReader(); const chunk = new TextDecoder().decode((await rd.read()).value); ac.abort();
  ok(sse.status === 200 && chunk.includes('data: '), 'Console Log live (SSE)');

  // --- Endpoint & Key, Combo, Token Saver, Skill, Quota ---
  const state = { gw: { combos: [{ name: 'c1' }] } };
  await post('/nus/sync', {
    client: state,
    providers: { prov: { base: `http://127.0.0.1:${MOCK}`, keys: ['k1', 'k2'] } },
    keys: ['nus-abc'],
    combos: [
      { name: 'fb', strategy: 'fallback', models: [{ p: 'prov', m: 'bad' }, { p: 'prov', m: 'good' }] },
      { name: 'rr', strategy: 'round', models: [{ p: 'prov', m: 'good' }, { p: 'prov', m: 'good2' }] },
    ],
    saver: { rtk: true, caveman: 'lite', max: 200 }, adapters: {}, agents: {},
  });
  const V = (body, key = 'nus-abc', h = {}) => fetch(`${B}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, ...h }, body: JSON.stringify(body) });
  ok((await V({ model: 'fb', messages: [] }, 'salah')).status === 401, 'gateway: API key salah → 401');
  const m1 = await (await fetch(`${B}/v1/models`, { headers: { Authorization: 'Bearer nus-abc' } })).json();
  ok(m1.data.map(x => x.id).join() === 'fb,rr', 'gateway: /v1/models = daftar combo');
  hits = [];
  const r1 = await V({ model: 'fb', messages: [{ role: 'user', content: 'hi' }] });
  const j1 = await r1.json();
  ok(r1.status === 200 && j1.choices[0].message.content === 'halo', 'combo fallback: model rusak → pindah ke model berikut');
  ok(hits.some(h => h.model === 'bad') && hits.some(h => h.model === 'good'), 'combo fallback: keduanya dicoba berurutan');
  ok(hits.every(h => /k[12]$/.test(h.key)), 'API key provider dipakai di sisi server');
  ok(hits.at(-1).sys && /ringkas/.test(hits.at(-1).sys), 'Token Saver: instruksi caveman disisipkan');
  hits = [];
  const long = 'baris\n'.repeat(500);
  await V({ model: 'rr', messages: [{ role: 'user', content: 'x' }, { role: 'tool', content: long }] });
  const stt = (await call('/nus/status')).j;
  ok(stt.ts.req >= 1 && stt.ts.saved > 0, 'Token Saver: RTK memangkas output tool', JSON.stringify(stt.ts));
  const rs = await V({ model: 'rr', stream: true, messages: [{ role: 'user', content: 'hi' }] });
  const txt = await rs.text();
  ok(rs.status === 200 && txt.includes('[DONE]') && txt.includes('hai'), 'streaming SSE diteruskan');
  await new Promise(r => setTimeout(r, 200));
  const q = (await call('/quota')).j, up = q.today.prov;
  ok(up && up.n >= 3 && up.err >= 1 && up.tin >= 11 + 5 && up.tout >= 7 + 3, 'Quota Tracker: request, error, token masuk/keluar', JSON.stringify(up));
  ok(up.models.good && up.models.good.n >= 1, 'Quota Tracker: rincian per model');

  await call('/skills', { method: 'PUT', body: { items: [
    { id: 's1', name: 'Ringkas', text: 'SELALU-RINGKAS', on: true },
    { id: 's2', name: 'Off', text: 'JANGAN-PAKAI', on: false },
    { id: 's3', name: 'Echo', text: 'x', on: true, run: { cmd: 'echo skill:$SKILL_INPUT' } },
  ] } });
  const sk = (await call('/skills')).j;
  ok(sk.items.length === 3 && sk.rev > 0, 'Skill: simpan & baca');
  const pr = (await call('/skills/prompt')).j.prompt;
  ok(pr.includes('SELALU-RINGKAS') && !pr.includes('JANGAN-PAKAI'), 'Skill: hanya yang aktif masuk prompt');
  hits = []; await V({ model: 'rr', messages: [{ role: 'user', content: 'x' }] }, 'nus-abc', { 'X-Nus-Skills': 'all' });
  ok(/SELALU-RINGKAS/.test(hits[0]?.sys || ''), 'Skill: disisipkan ke gateway via header X-Nus-Skills');
  const sr = (await post('/skills/run', { id: 's3', input: 'dunia' })).j;
  await new Promise(r => setTimeout(r, 500));
  ok(/skill:dunia/.test((await post('/exec/poll', { job: sr.job })).j.stdout), 'Skill: eksekusi perintah dengan input via env');
  ok((await post('/skills/run', { id: 's1' })).s === 400, 'Skill instruksi-saja tidak bisa di-run');
  await call('/skills?id=s2', { method: 'DELETE' });
  ok((await call('/skills')).j.items.length === 2, 'Skill: hapus');
  const boot3 = await call('/nus-boot.js', { headers: { 'Sec-Fetch-Site': 'same-origin' } }, false);
  ok(String(boot3.j).includes('"c1"') && String(boot3.j).includes('SELALU-RINGKAS'), 'boot: state Endpoint/Combo & Skill dipulihkan dari backend');

  // --- Install AI agent sesuai OS ---
  const ag = (await call('/agents')).j;
  ok(ag.agents.length === 23 && ag.agents.every(a => 'command' in a && 'supported' in a), 'agents: katalog 23 agent dengan rencana per-OS');
  const ap = (await call('/agents/plan?id=claude')).j;
  ok(/npm i -g @anthropic-ai\/claude-code/.test(ap.command), 'agents/plan: perintah npm untuk Claude Code', ap.command);
  const dry = (await post('/agents/install', { id: 'claude' })).j;
  ok(dry.dry === true, 'agents/install tanpa confirm = dry-run (tidak menjalankan apa pun)');
  ok((await post('/agents/install', { id: 'antigravity', confirm: true })).s === 422, 'agent manual ditolak dengan alasan');
  ok((await post('/agents/install', { id: 'nope' })).s === 404, 'agent tak dikenal → 404');
} catch (e) {
  fail++; console.log('✗ galat tak terduga:', e);
} finally {
  srv.kill('SIGTERM'); mock.close();
  await new Promise(r => setTimeout(r, 400));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) console.log('--- log server ---\n' + srvOut.split('\n').slice(-15).join('\n'));
  process.exit(fail ? 1 : 0);
}
