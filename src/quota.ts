import { readJson, writeJson, debounced } from './store';

interface ModelUse { n: number; tin: number; tout: number }
interface ProvUse { n: number; err: number; tin: number; tout: number; est: number; last: number; models: Record<string, ModelUse> }
interface UsageFile { days: Record<string, Record<string, ProvUse>>; saver: { req: number; saved: number; orig: number } }

const U: UsageFile = readJson<UsageFile>('usage.json', { days: {}, saver: { req: 0, saved: 0, orig: 0 } });
const today = () => new Date().toISOString().slice(0, 10);
const save = debounced(() => {
  const keep = Object.keys(U.days).sort().slice(-45);
  for (const d of Object.keys(U.days)) if (!keep.includes(d)) delete U.days[d];
  writeJson('usage.json', U);
});

/** Catat satu panggilan provider: jumlah request, error, token masuk/keluar (est=1 bila token diperkirakan). */
export function record(provider: string, model: string, ok: boolean, tin = 0, tout = 0, estimated = false) {
  const day = (U.days[today()] ||= {});
  const p = (day[provider] ||= { n: 0, err: 0, tin: 0, tout: 0, est: 0, last: 0, models: {} });
  p.last = Date.now();
  if (!ok) { p.err++; save(); return; }
  p.n++; p.tin += tin; p.tout += tout; if (estimated) p.est++;
  const m = (p.models[model] ||= { n: 0, tin: 0, tout: 0 });
  m.n++; m.tin += tin; m.tout += tout;
  save();
}

export function recordSaver(saved: number, orig: number) { U.saver.req++; U.saver.saved += saved; U.saver.orig += orig; save(); }

/** Format kompatibel dengan frontend lama (use[p].n, ts) + detail token. */
export function status() {
  const d = today(), day = U.days[d] || {}, use: Record<string, any> = {};
  for (const [p, v] of Object.entries(day)) use[p] = { d, ...v };
  return { ok: true, use, ts: U.saver };
}

export function history(days = 14) {
  const keys = Object.keys(U.days).sort().slice(-days);
  return keys.map(date => {
    const t = { n: 0, err: 0, tin: 0, tout: 0 };
    for (const v of Object.values(U.days[date])) { t.n += v.n; t.err += v.err; t.tin += v.tin; t.tout += v.tout; }
    return { date, ...t, providers: U.days[date] };
  });
}
