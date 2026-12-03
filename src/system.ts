import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, ChildProcess, SpawnOptions } from 'child_process';
import { WORKSPACE } from './config';
import { BOOT } from './logs';

export type EnvKind = 'windows' | 'macos' | 'linux' | 'termux';
export type ShellKind = 'cmd' | 'powershell' | 'posix';

export const isWin = process.platform === 'win32';
export const isTermux = /com\.termux/.test(process.env.PREFIX || '') || !!process.env.TERMUX_VERSION;
export const envKind: EnvKind = isWin ? 'windows' : process.platform === 'darwin' ? 'macos' : isTermux ? 'termux' : 'linux';

export interface ShellInfo { file: string; kind: ShellKind }

export function pickShell(): ShellInfo {
  if (isWin) {
    const ps = (process.env.NUS_SHELL || '').toLowerCase() === 'powershell';
    return ps
      ? { file: 'powershell.exe', kind: 'powershell' }
      : { file: process.env.ComSpec || 'cmd.exe', kind: 'cmd' };
  }
  if (isTermux) {
    const p = process.env.PREFIX || '/data/data/com.termux/files/usr';
    for (const s of ['bash', 'sh']) if (fs.existsSync(path.join(p, 'bin', s))) return { file: path.join(p, 'bin', s), kind: 'posix' };
  }
  const sh = process.env.SHELL || '';
  if (/(bash|zsh|sh)$/.test(sh) && fs.existsSync(sh) && !/fish|nu$/.test(sh)) return { file: sh, kind: 'posix' };
  return { file: fs.existsSync('/bin/sh') ? '/bin/sh' : 'sh', kind: 'posix' };
}

/** PATH yang diperluas: lokasi umum hasil `npm i -g` / pipx / installer user supaya agent yang baru dipasang langsung terdeteksi. */
export function augmentedPath(): string {
  const sep = isWin ? ';' : ':', home = os.homedir();
  const extra = isWin
    ? [path.join(process.env.APPDATA || '', 'npm'), path.join(home, '.local', 'bin')]
    : [path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const cur = (process.env.PATH || process.env.Path || '').split(sep).filter(Boolean);
  return [...cur, ...extra.filter(e => e && !cur.includes(e))].join(sep);
}

export function childEnv(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, [isWin ? 'Path' : 'PATH']: augmentedPath() };
  for (const [k, v] of Object.entries(extra)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && v != null) e[k] = String(v);
  return e;
}

/** Jalankan satu string perintah lewat shell yang sesuai OS. */
export function spawnShell(command: string, opts: SpawnOptions = {}): ChildProcess {
  const sh = pickShell();
  const base: SpawnOptions = { cwd: WORKSPACE, env: childEnv(), windowsHide: true, ...opts };
  if (sh.kind === 'cmd') return spawn(sh.file, ['/d', '/s', '/c', `"${command}"`], { ...base, windowsVerbatimArguments: true });
  if (sh.kind === 'powershell') return spawn(sh.file, ['-NoProfile', '-NonInteractive', '-Command', command], base);
  return spawn(sh.file, ['-c', command], { ...base, detached: true });
}

export function killTree(p: ChildProcess) {
  if (!p.pid) return;
  try {
    if (isWin) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-p.pid, 'SIGKILL');
  } catch { try { p.kill('SIGKILL'); } catch { /* sudah mati */ } }
}

/** Perintah singkat dengan timeout; selalu resolve (tidak melempar). */
export function runShort(command: string, ms = 8000): Promise<{ out: string; code: number | null }> {
  return new Promise(ok => {
    let out = '', done = false;
    const p = spawnShell(command);
    const fin = (code: number | null) => { if (done) return; done = true; clearTimeout(t); ok({ out: out.trim(), code }); };
    const t = setTimeout(() => { killTree(p); fin(null); }, ms);
    p.stdout?.on('data', c => out += c);
    p.stderr?.on('data', c => out += c);
    p.on('close', fin);
    p.on('error', () => fin(127));
  });
}

/** Cari binary di PATH tanpa menjalankan proses (hormati PATHEXT di Windows). */
export function which(bin: string): string | null {
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const dir of augmentedPath().split(isWin ? ';' : ':')) {
    for (const ext of exts) {
      const f = path.join(dir, bin + ext.toLowerCase());
      const g = path.join(dir, bin + ext);
      for (const c of [f, g]) { try { if (fs.statSync(c).isFile()) return c; } catch { /* lanjut */ } }
    }
  }
  return null;
}

export function pkgManager(): string {
  const order = isWin ? ['winget', 'choco', 'scoop'] : isTermux ? ['pkg'] : process.platform === 'darwin'
    ? ['brew'] : ['apt-get', 'dnf', 'pacman', 'apk', 'zypper'];
  return order.find(b => which(b)) || '';
}

/** Perintah memasang prasyarat (Node/Python/curl/git) sesuai lingkungan. */
export function prereqHint(tool: 'node' | 'python' | 'curl' | 'git'): string {
  const pm = pkgManager();
  const names: Record<string, Record<string, string>> = {
    node: { winget: 'OpenJS.NodeJS.LTS', choco: 'nodejs-lts', scoop: 'nodejs-lts', pkg: 'nodejs', brew: 'node', 'apt-get': 'nodejs npm', dnf: 'nodejs npm', pacman: 'nodejs npm', apk: 'nodejs npm', zypper: 'nodejs npm' },
    python: { winget: 'Python.Python.3.12', choco: 'python', scoop: 'python', pkg: 'python', brew: 'python', 'apt-get': 'python3 python3-pip', dnf: 'python3 python3-pip', pacman: 'python python-pip', apk: 'python3 py3-pip', zypper: 'python3 python3-pip' },
    curl: { pkg: 'curl', brew: 'curl', 'apt-get': 'curl', dnf: 'curl', pacman: 'curl', apk: 'curl', zypper: 'curl' },
    git: { winget: 'Git.Git', choco: 'git', scoop: 'git', pkg: 'git', brew: 'git', 'apt-get': 'git', dnf: 'git', pacman: 'git', apk: 'git', zypper: 'git' },
  };
  const n = names[tool][pm];
  if (!pm || !n) return `Pasang ${tool} secara manual lalu jalankan ulang.`;
  const cmd: Record<string, string> = {
    winget: `winget install ${n}`, choco: `choco install ${n} -y`, scoop: `scoop install ${n}`, pkg: `pkg install -y ${n}`,
    brew: `brew install ${n}`, 'apt-get': `sudo apt-get install -y ${n}`, dnf: `sudo dnf install -y ${n}`,
    pacman: `sudo pacman -S --noconfirm ${n}`, apk: `sudo apk add ${n}`, zypper: `sudo zypper install -y ${n}`,
  };
  return cmd[pm];
}

export function sysInfo() {
  let user = '', home = '';
  try { user = os.userInfo().username; home = os.homedir(); } catch { /* sandbox */ }
  const sh = pickShell();
  const t = (b: string) => !!which(b);
  return {
    ok: true, name: 'ChatNUS Bridge', v: 4, root: WORKSPACE,
    env: envKind, platform: process.platform, arch: process.arch, node: process.version,
    shell: sh.file, shellKind: sh.kind, termux: isTermux,
    pkgManager: pkgManager(),
    tools: { node: t('node'), npm: t('npm'), git: t('git'), curl: t('curl'), python: t('python3') || t('python') || t('py'), pip: t('pip3') || t('pip'), pipx: t('pipx') },
    host: os.hostname(), user, home, up: Math.round((Date.now() - BOOT) / 1000),
  };
}
