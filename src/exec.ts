import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ChildProcess } from 'child_process';
import { DATA_DIR, WORKSPACE, JOB_MS, ALLOW_EXEC, UNSAFE } from './config';
import { clog, Level } from './logs';
import { spawnShell, killTree, childEnv, isWin } from './system';

export interface Job {
  id: string; cmd: string; src: string; cwd: string;
  so: string; se: string; code: number | null; done: boolean;
  t0: number; t1: number; child: ChildProcess | null;
}
export const JOBS = new Map<string, Job>();
const HISTORY = path.join(DATA_DIR, 'jobs.ndjson');
const cap = (s: string, c: unknown) => (s + c).slice(-1_000_000);
const lvOf = (l: string, d: Level): Level =>
  /\b(error|err!|fatal|failed|gagal|traceback|exception|not found|tidak ditemukan)\b/i.test(l) ? 'E' : d;

/** Pemblokir perintah yang hampir pasti merusak sistem. Bukan sandbox: pengaman utama tetap token + bind loopback. */
const DANGER: [RegExp, string][] = [
  [/\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z-]+\s+)*(\/|\/\*|~\/?|\$HOME\/?|\*)(\s|$|;|&|\|)/, 'rm -rf pada root/home'],
  [/\bmkfs(\.\w+)?\b/, 'mkfs (format disk)'],
  [/\bdd\b[^|;&]*\bof=\/dev\/(sd|nvme|mmcblk|disk|hd)/, 'dd ke perangkat disk'],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'fork bomb'],
  [/>\s*\/dev\/(sd|nvme|mmcblk|disk)/, 'menulis langsung ke disk'],
  [/(^|[;&|]\s*)(sudo\s+)?(shutdown|poweroff|halt|reboot)\b/, 'shutdown/reboot'],
  [/\bformat\s+[a-zA-Z]:/i, 'format drive Windows'],
  [/\b(del|erase)\s+(\/[a-z]\s+)*\/[sq][^&|]*\s[a-zA-Z]:\\(\s|$)/i, 'hapus massal drive Windows'],
  [/\b(rd|rmdir)\s+(\/[sq]\s*)+[a-zA-Z]:\\(\s|$)/i, 'hapus massal drive Windows'],
];

export function guard(cmd: string): string | null {
  if (!ALLOW_EXEC) return 'Eksekusi shell dimatikan (NUS_ALLOW_EXEC=0)';
  if (UNSAFE) return null;
  for (const [re, why] of DANGER) if (re.test(cmd)) return `Diblokir pengaman: ${why}. Set NUS_UNSAFE=1 bila memang disengaja.`;
  return null;
}

export function resolveCwd(c?: unknown): string {
  if (!c) return WORKSPACE;
  try { const p = path.resolve(String(c)); if (fs.statSync(p).isDirectory()) return p; } catch { /* pakai workspace */ }
  return WORKSPACE;
}

export function startJob(d: { cmd?: unknown; cwd?: unknown; env?: unknown; src?: unknown }): Job {
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const cwd = resolveCwd(d.cwd);
  const j: Job = { id, cmd: String(d.cmd || '').slice(0, 2000), src: String(d.src || 'app').slice(0, 40), cwd, so: '', se: '', code: null, done: false, t0: Date.now(), t1: 0, child: null };
  JOBS.set(id, j);
  const tg = 'job:' + id.slice(-4);
  clog('I', tg, '$ ' + j.cmd.slice(0, 300) + (cwd !== WORKSPACE ? `   (di ${cwd})` : ''));
  const env = childEnv(d.env && typeof d.env === 'object' ? (d.env as Record<string, unknown>) : {});
  const p = spawnShell(String(d.cmd || ''), { cwd, env });
  j.child = p;
  const lb = { o: '', e: '' };
  const feed = (k: 'o' | 'e', dv: Level, c: Buffer) => {
    lb[k] += c; const ps = lb[k].split(/\r?\n|\r/); lb[k] = ps.pop() || '';
    ps.forEach(l => clog(lvOf(l, dv), tg, l));
  };
  p.stdout?.on('data', c => { j.so = cap(j.so, c); feed('o', 'I', c); });
  p.stderr?.on('data', c => { j.se = cap(j.se, c); feed('e', 'W', c); });
  p.stdin?.on('error', () => { /* proses sudah selesai */ });
  const tm = setTimeout(() => { j.se += `\n[dihentikan: melewati ${Math.round(JOB_MS / 60000)} menit]`; killTree(p); }, JOB_MS);
  const fin = (code: number | null) => {
    if (j.done) return;
    j.done = true; j.code = code; j.t1 = Date.now(); clearTimeout(tm);
    if (lb.o) clog(lvOf(lb.o, 'I'), tg, lb.o);
    if (lb.e) clog(lvOf(lb.e, 'W'), tg, lb.e);
    clog(code === 0 ? 'OK' : 'E', tg, (code === 0 ? 'selesai' : 'berhenti dengan kode ' + code) + ` (${((j.t1 - j.t0) / 1000).toFixed(1)} dtk)`);
    try { fs.appendFileSync(HISTORY, JSON.stringify({ id, cmd: j.cmd, src: j.src, cwd, code, t0: j.t0, ms: j.t1 - j.t0 }) + '\n', { mode: 0o600 }); } catch { /* abaikan */ }
    setTimeout(() => JOBS.delete(id), 15 * 60_000).unref();
  };
  p.on('close', fin);
  p.on('error', e => { j.se += String(e.message); fin(127); });
  return j;
}

export const cancelJob = (j: Job) => { if (!j.done) { j.se += '\n[dihentikan pengguna]'; if (j.child) killTree(j.child); } };
export const writeJob = (j: Job, s: string) => { try { j.child?.stdin?.write(s); return true; } catch { return false; } };

export const jobView = (j: Job) => ({ id: j.id, cmd: j.cmd, src: j.src, done: j.done, code: j.code, ms: (j.t1 || Date.now()) - j.t0 });

export function pollView(j: Job) {
  return j.done
    ? { done: true, stdout: j.so, stderr: j.se, code: j.code, ms: j.t1 - j.t0 }
    : { done: false, size: j.so.length + j.se.length, ms: Date.now() - j.t0, stdout: j.so.slice(-20000), stderr: j.se.slice(-20000) };
}

export function history(limit = 100) {
  try {
    return fs.readFileSync(HISTORY, 'utf8').split('\n').filter(Boolean).slice(-limit).reverse().map(l => JSON.parse(l));
  } catch { return []; }
}

/** Perintah singkat sinkron (maks 120 dtk) untuk /exec. */
export function execOnce(cmd: string, cwd?: unknown): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise(ok => {
    const p = spawnShell(cmd, { cwd: resolveCwd(cwd) });
    let so = '', se = '', done = false;
    const fin = (code: number | null) => { if (done) return; done = true; clearTimeout(kill); ok({ stdout: so, stderr: se, code }); };
    const kill = setTimeout(() => { killTree(p); se += '\n[dihentikan: melewati 120 detik]'; }, 120_000);
    p.stdout?.on('data', c => so = cap(so, c));
    p.stderr?.on('data', c => se = cap(se, c));
    p.on('close', fin);
    p.on('error', e => { se += String(e.message); fin(127); });
  });
}

const LANGS: Record<string, [string, string]> = {
  python: ['py', isWin ? 'python main.py' : 'python3 main.py'], js: ['js', 'node main.js'], ts: ['ts', 'npx -y tsx main.ts'],
  bash: ['sh', 'bash main.sh'], php: ['php', 'php main.php'], ruby: ['rb', 'ruby main.rb'], perl: ['pl', 'perl main.pl'],
  go: ['go', 'go run main.go'], lua: ['lua', 'lua main.lua'], c: ['c', 'gcc main.c -o a.out && ./a.out'],
  cpp: ['cpp', 'g++ main.cpp -o a.out && ./a.out'], java: ['java', 'java main.java'], rust: ['rs', 'rustc main.rs -o a.out && ./a.out'],
};

/** Jalankan potongan kode di folder sementara dalam workspace. */
export function runCode(lang: string, code: string): Promise<{ output: string; code: number | null; ms: number } | { error: string }> {
  const m = LANGS[lang];
  if (!m) return Promise.resolve({ error: 'Bahasa tidak didukung: ' + lang });
  const dir = fs.mkdtempSync(path.join(WORKSPACE, '.nus_run-'));
  fs.writeFileSync(path.join(dir, 'main.' + m[0]), code);
  return new Promise(ok => {
    const t0 = Date.now(); let out = '', done = false;
    const p = spawnShell(m[1], { cwd: dir });
    const add = (c: unknown) => { out = cap(out, c); };
    const fin = (c: number | null) => {
      if (done) return; done = true; clearTimeout(kill);
      fs.rmSync(dir, { recursive: true, force: true });
      ok({ output: out, code: c, ms: Date.now() - t0 });
    };
    const kill = setTimeout(() => { killTree(p); add('\n[dihentikan: melewati 120 detik]'); }, 120_000);
    p.stdout?.on('data', add); p.stderr?.on('data', add);
    p.on('close', fin); p.on('error', e => { add(String(e.message)); fin(127); });
  });
}

export function killAll() { for (const j of JOBS.values()) if (!j.done && j.child) killTree(j.child); }
