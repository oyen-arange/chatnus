import { Req, Res, send, readBody, corsHeaders, safeEq } from './http';
import { readJson, writeJson } from './store';
import { WORKSPACE, JOB_MS } from './config';
import { clog, stripAnsi } from './logs';
import { spawnShell, killTree, childEnv, isWin } from './system';
import { apply as applySaver, SaverCfg } from './saver';
import * as quota from './quota';
import * as skills from './skills';
import { resolveCwd } from './exec';

interface Entry { p: string; m: string; a?: string }
interface Combo { name: string; strategy: 'fallback' | 'round' | 'fusion'; judge?: Entry | null; models: Entry[] }
interface Adapter { on?: boolean; models: Entry[] }
interface AgentCfg { cmd: string; cwd?: string; env?: Record<string, string> }
interface GWState {
  providers: Record<string, { base: string; keys: string[] }>;
  keys: string[]; combos: Combo[];
  adapters: { vision?: Adapter; audio?: Adapter };
  saver: SaverCfg; agents: Record<string, AgentCfg>;
  client: unknown;   // salinan state UI (Endpoint & Key, Combo, dst.) agar pulih di browser baru
}

let GW: GWState = readJson<GWState>('gateway.json', { providers: {}, keys: [], combos: [], adapters: {}, saver: {}, agents: {}, client: null });
const RR: Record<string, number> = {};

export function sync(b: any) {
  GW = {
    providers: b.providers || {}, keys: Array.isArray(b.keys) ? b.keys : [], combos: b.combos || [],
    adapters: b.adapters || {}, saver: b.saver || {}, agents: b.agents || {}, client: b.client ?? GW.client,
  };
  writeJson('gateway.json', GW);
  clog('I', 'gateway', `sinkron: ${GW.combos.length} combo, ${GW.keys.length} API key gateway, ${Object.keys(GW.providers).length} provider`);
}
export const clientState = () => GW.client;

/* ---------- AI Agent sebagai anggota combo ---------- */
const textOf = (c: any): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && x.type === 'text' ? x.text : '')).join('\n') : '';
const cleanAgent = (s: string) => stripAnsi(s).split('\n').filter(l => !/^\s*[╭╮╰╯┌┐└┘┏┓┗┛╔╗╚╝─━═]{5,}\s*$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();

function agentRun(ag: AgentCfg, prompt: string): Promise<string> {
  return new Promise((ok, no) => {
    if (isWin) prompt = prompt.replace(/\r?\n/g, ' ').replace(/"/g, "'");
    const cmd = String(ag.cmd || '').replace(/\{goal\}/g, isWin ? '"%NUS_GOAL%"' : '"$NUS_GOAL"');
    const p = spawnShell(cmd, { cwd: resolveCwd(ag.cwd) || WORKSPACE, env: childEnv({ ...(ag.env || {}), NUS_GOAL: prompt }) });
    let so = '', se = '';
    const tm = setTimeout(() => { killTree(p); no(new Error('agent melewati batas waktu')); }, JOB_MS);
    p.stdout?.on('data', c => so = (so + c).slice(-1e6));
    p.stderr?.on('data', c => se = (se + c).slice(-2e5));
    p.on('error', e => { clearTimeout(tm); no(e); });
    p.on('close', code => { clearTimeout(tm); (code === 0 || so.trim()) ? ok(so) : no(new Error(`kode ${code} ${stripAnsi(se).slice(-200)}`)); });
    p.stdin?.on('error', () => { /* abaikan */ }); p.stdin?.end();
  });
}

async function callAgent(e: Entry, body: any, stream: boolean): Promise<Response> {
  const id0 = e.a || e.m, ag = GW.agents[id0];
  if (!ag || !ag.cmd) throw new Error(`agent ${id0}: belum disinkronkan (buka menu Combo, lalu simpan)`);
  const ms: any[] = body.messages || [], sys = ms.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n');
  const conv = ms.filter(m => m.role !== 'system'), last = conv.length ? textOf(conv[conv.length - 1].content) : '';
  const hist = conv.slice(0, -1).map(m => (m.role === 'assistant' ? 'Asisten: ' : 'Pengguna: ') + textOf(m.content)).join('\n');
  const prompt = [sys && '[Instruksi]\n' + sys, hist && '[Percakapan sebelumnya]\n' + hist, '[Permintaan]\n' + last].filter(Boolean).join('\n\n');
  clog('I', 'combo', `agent ${id0} menjalankan permintaan…`);
  const t0 = Date.now(), text = cleanAgent(await agentRun(ag, prompt));
  clog('OK', 'combo', `agent ${id0} selesai (${((Date.now() - t0) / 1000).toFixed(1)} dtk)`);
  quota.record('agent', id0, true);
  const id = 'chatcmpl-' + Date.now().toString(36), model = 'agent/' + id0, created = Math.floor(Date.now() / 1000);
  if (!stream) return new Response(JSON.stringify({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }), { headers: { 'Content-Type': 'application/json' } });
  const ch = (delta: object, fr: string | null) => 'data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: fr }] }) + '\n\n';
  return new Response(ch({ role: 'assistant', content: text }, null) + ch({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

/* ---------- panggilan ke provider, rotasi API key ---------- */
const estimate = (v: unknown) => Math.ceil(JSON.stringify(v ?? '').length / 4);
const usageOf = (j: any) => j && j.usage ? [Number(j.usage.prompt_tokens) || 0, Number(j.usage.completion_tokens) || 0] as const : null;

async function callOne(e: Entry, body: any, stream: boolean, signal?: AbortSignal): Promise<Response> {
  if (e.a || e.p === 'agent') return callAgent(e, body, stream);
  const pv = GW.providers[e.p];
  if (!pv || !pv.keys.length) throw new Error(`${e.p}: key belum disinkronkan`);
  const n = pv.keys.length, s = RR['k' + e.p] = ((RR['k' + e.p] ?? -1) + 1) % n;
  let last = '';
  for (let i = 0; i < n; i++) {
    let r: Response;
    try {
      r = await fetch(pv.base.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pv.keys[(s + i) % n] },
        body: JSON.stringify({ ...body, model: e.m, stream }),
      });
    } catch (er) { last = String((er as Error).message); quota.record(e.p, e.m, false); continue; }
    if (r.ok) return r;
    last = r.status + ' ' + (await r.text()).slice(0, 160);
    quota.record(e.p, e.m, false);
    if (![401, 402, 403, 429].includes(r.status) && r.status < 500) break;
  }
  throw new Error(`${e.p}/${e.m} → ${last}`);
}

/* ---------- /v1/models & /v1/chat/completions ---------- */
export async function handleV1(req: Req, res: Res, url: string) {
  const J = (c: number, o: unknown) => send(req, res, c, o, true);
  const key = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (!key || !GW.keys.some(k => safeEq(k, key))) return J(401, { error: { message: 'API key salah. Pakai key nus-… dari menu Endpoint & Key.' } });
  if (url === '/v1/models') return J(200, { object: 'list', data: GW.combos.map(c => ({ id: c.name, object: 'model', owned_by: 'chatnus' })) });
  if (url !== '/v1/chat/completions' || req.method !== 'POST') return J(404, { error: { message: 'Endpoint tidak ada' } });

  const body = await readBody(req), c = GW.combos.find(x => x.name === body.model);
  if (!c) return J(404, { error: { message: `Combo "${body.model}" tidak ada. Isi "model" dengan nama combo.` } });

  // Skill (opsional lewat header X-Nus-Skills: all | id1,id2) + Token Saver
  const sk = String(req.headers['x-nus-skills'] || '').trim();
  const extra: string[] = [];
  if (sk) { const t = skills.promptFor(sk === 'all' ? undefined : sk.split(',').map(s => s.trim())); if (t) extra.push(t); }
  const sv = GW.saver || {};
  if (sv.rtk || sv.caveman || sv.ponytail || extra.length) {
    const r = applySaver(body.messages, sv, extra);
    body.messages = r.messages;
    if (r.saved || sv.rtk) quota.recordSaver(r.saved, r.orig);
  }

  const txt = JSON.stringify(body.messages || ''), ad = GW.adapters || {};
  let pool = c.models.slice();
  if (/"image_url"/.test(txt) && ad.vision?.on && ad.vision.models.length) pool = ad.vision.models.slice();
  else if (/"input_audio"/.test(txt) && ad.audio?.on && ad.audio.models.length) pool = ad.audio.models.slice();
  if (!pool.length) return J(400, { error: { message: `Combo "${c.name}" belum punya model` } });

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const tin0 = estimate(body.messages);

  const out = async (r: Response, e: Entry) => {
    if (!body.stream) {
      const j: any = await r.json();
      const u = usageOf(j);
      if (e.p !== 'agent') quota.record(e.p, e.m, true, u ? u[0] : tin0, u ? u[1] : estimate(j?.choices?.[0]?.message?.content), !u);
      return J(200, j);
    }
    res.writeHead(200, { ...corsHeaders(req, true), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Nus-Model': `${e.p}/${e.m}` });
    let tail = '', bytes = 0;
    for await (const ch of r.body as any) {
      res.write(ch); bytes += ch.length;
      tail = (tail + Buffer.from(ch).toString('utf8')).slice(-3000);
    }
    res.end();
    let u: readonly [number, number] | null = null;
    const m = [...tail.matchAll(/"usage"\s*:\s*(\{[^{}]*\})/g)].pop();
    if (m) { try { u = usageOf({ usage: JSON.parse(m[1]) }); } catch { /* tidak lengkap */ } }
    if (e.p !== 'agent') quota.record(e.p, e.m, true, u ? u[0] : tin0, u ? u[1] : Math.ceil(bytes / 12), !u);
  };

  try {
    if (c.strategy === 'round') { const k = RR[c.name] = ((RR[c.name] ?? -1) + 1) % pool.length; pool = pool.slice(k).concat(pool.slice(0, k)); }
    if (c.strategy === 'fusion' && pool.length > 1) {
      const rs = (await Promise.allSettled(pool.map(e => callOne(e, body, false, ac.signal).then(r => r.json()).then((j: any) => {
        const u = usageOf(j); if (e.p !== 'agent') quota.record(e.p, e.m, true, u ? u[0] : tin0, u ? u[1] : 0, !u);
        return { e, t: j.choices[0].message.content as string };
      })))).filter((x): x is PromiseFulfilledResult<{ e: Entry; t: string }> => x.status === 'fulfilled').map(x => x.value);
      if (!rs.length) throw new Error('semua model panel gagal');
      const jd = c.judge || pool[0];
      const note = 'Kamu hakim. Gabungkan jawaban panel berikut menjadi SATU jawaban akhir terbaik: buang yang salah, ambil yang paling akurat dan lengkap. Jangan menyebut panel atau hakim.';
      const r = await callOne(jd, {
        ...body,
        messages: [{ role: 'system', content: note }, ...(body.messages || []),
          { role: 'user', content: 'Jawaban panel:\n\n' + rs.map((x, i) => `[${i + 1}] ${x.e.m}:\n${x.t}`).join('\n\n') }],
      }, !!body.stream, ac.signal);
      return await out(r, jd);
    }
    const errs: string[] = [];
    for (const e of pool) {
      try { return await out(await callOne(e, body, !!body.stream, ac.signal), e); }
      catch (er) { errs.push((er as Error).message); clog('W', 'combo', `${c.name}: ${(er as Error).message} → coba model berikutnya`); if (res.headersSent) return res.end(); }
    }
    J(502, { error: { message: 'Semua model di combo gagal', detail: errs } });
  } catch (er) {
    clog('E', 'combo', (er as Error).message);
    if (!res.headersSent) J(502, { error: { message: (er as Error).message } }); else res.end();
  }
}
