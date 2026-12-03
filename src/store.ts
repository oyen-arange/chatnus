import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './config';

/** Penyimpanan JSON sederhana: tulis atomik (tmp + rename), izin 0600 karena bisa berisi API key. */
export function readJson<T>(name: string, def: T): T {
  try {
    return { ...def, ...JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')) };
  } catch {
    return def;
  }
}

export function writeJson(name: string, val: unknown): void {
  const f = path.join(DATA_DIR, name), tmp = f + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(val), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (e) {
    console.error('Gagal menyimpan', name, (e as Error).message);
  }
}

/** Simpan tertunda (debounce) agar penulisan disk tidak terjadi di tiap request. */
export function debounced(fn: () => void, ms = 1500): () => void {
  let t: NodeJS.Timeout | undefined;
  return () => { clearTimeout(t); t = setTimeout(fn, ms); t.unref?.(); };
}
