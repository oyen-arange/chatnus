import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './config';

export type Level = 'I' | 'W' | 'E' | 'OK';
export interface LogRow { id: number; t: number; lv: Level; tag: string; msg: string }

const FILE = path.join(DATA_DIR, 'console.ndjson');
const MAX_ROWS = 3000, MAX_FILE = 5 * 1024 * 1024;
const rows: LogRow[] = [];
const subs = new Set<(r: LogRow) => void>();
export const BOOT = Date.now();
let seq = 0;

export const stripAnsi = (s: unknown) =>
  String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');

// Riwayat dari sesi sebelumnya (ekor file) agar Console Log tidak kosong setelah restart.
try {
  const tail = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).slice(-500);
  for (const l of tail) { try { const r = JSON.parse(l) as LogRow; rows.push(r); seq = Math.max(seq, r.id); } catch { /* baris rusak */ } }
} catch { /* belum ada */ }

function persist(r: LogRow) {
  try {
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_FILE) fs.renameSync(FILE, FILE + '.1');
    fs.appendFileSync(FILE, JSON.stringify(r) + '\n', { mode: 0o600 });
  } catch { /* log tidak boleh membuat server mati */ }
}

export function clog(lv: Level, tag: string, msg: unknown): void {
  for (const line of stripAnsi(msg).split(/\r?\n|\r/)) {
    if (!line.trim()) continue;
    const r: LogRow = { id: ++seq, t: Date.now(), lv, tag, msg: line.slice(0, 2000) };
    rows.push(r);
    persist(r);
    subs.forEach(f => { try { f(r); } catch { /* subscriber putus */ } });
  }
  while (rows.length > MAX_ROWS) rows.shift();
}

export const lastId = () => seq;
export const since = (id: number, max = 600) => rows.filter(r => r.id > id).slice(-max);
export const subscribe = (f: (r: LogRow) => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function clearLogs() { rows.length = 0; try { fs.writeFileSync(FILE, ''); } catch { /* abaikan */ } }

/** Semua console.log/warn/error server ikut tampil di halaman Console Log. */
export function hookConsole() {
  const o = { l: console.log.bind(console), w: console.warn.bind(console), e: console.error.bind(console) };
  const j = (a: unknown[]) => a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  console.log = (...a) => { o.l(...a); clog('I', 'bridge', j(a)); };
  console.warn = (...a) => { o.w(...a); clog('W', 'bridge', j(a)); };
  console.error = (...a) => { o.e(...a); clog('E', 'bridge', j(a)); };
}
