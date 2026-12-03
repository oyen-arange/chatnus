import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.resolve(process.env.NUS_DATA || path.join(ROOT_DIR, 'data'));
export const WORKSPACE = path.resolve(process.env.NUS_WORKSPACE || path.join(ROOT_DIR, 'workspace'));
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export const PORT = Number(process.env.PORT) || 8787;
export const HOST = process.env.HOST || '127.0.0.1';
export const JOB_MS = (Number(process.env.NUS_JOB_MINUTES) || 30) * 60_000;
export const ALLOW_EXEC = process.env.NUS_ALLOW_EXEC !== '0';
export const UNSAFE = process.env.NUS_UNSAFE === '1';
export const list = (v?: string) => (v || '').split(',').map(s => s.trim()).filter(Boolean);
export const EXTRA_ORIGINS = list(process.env.NUS_ORIGINS);
export const EXTRA_HOSTS = list(process.env.NUS_ALLOWED_HOSTS).map(h => h.toLowerCase());
export const isLoopbackBind = ['127.0.0.1', 'localhost', '::1'].includes(HOST);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE, { recursive: true });

/** Token bridge: NUS_TOKEN (atau IB_TOKEN lama). Kalau kosong dibuat acak & disimpan di data/token.txt (mode 0600). */
function loadToken(): string {
  const env = process.env.NUS_TOKEN || process.env.IB_TOKEN;
  if (env) return env;
  const f = path.join(DATA_DIR, 'token.txt');
  try {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (t.length >= 16) return t;
  } catch { /* belum ada */ }
  const t = 'nus_' + crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(f, t + '\n', { mode: 0o600 });
  return t;
}
export const TOKEN = loadToken();
