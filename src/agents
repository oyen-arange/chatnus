import os from 'os';
import path from 'path';
import fs from 'fs';
import { isWin, isTermux, envKind, which, prereqHint, runShort } from './system';

type Kind = 'npm' | 'pip' | 'script' | 'manual';
// [id, nama, binary, template perintah run, jenis, spesifikasi (paket npm/pip, perintah skrip, atau catatan)]
const CATALOG: [string, string, string, string, Kind, string][] = [
  ['claude', 'Claude Code', 'claude', 'claude -p {goal}', 'npm', '@anthropic-ai/claude-code'],
  ['codex', 'Codex CLI', 'codex', 'codex exec {goal}', 'npm', '@openai/codex'],
  ['geminicli', 'Gemini CLI', 'gemini', 'gemini -p {goal}', 'npm', '@google/gemini-cli'],
  ['deepseekharness', 'DeepSeek Harness', 'dsh', 'dsh headless {goal}', 'npm', '@deepseek-ai/dsh'],
  ['hermes', 'Hermes Agent', 'hermes', 'hermes chat -q {goal}', 'script', 'curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash'],
  ['openclaw', 'OpenClaw', 'openclaw', 'openclaw agent --message {goal}', 'npm', 'openclaw@latest'],
  ['opencode', 'OpenCode', 'opencode', 'opencode run {goal}', 'npm', 'opencode-ai'],
  ['aider', 'Aider', 'aider', 'aider --yes --message {goal}', 'pip', 'aider-chat'],
  ['cursor', 'Cursor Agent', 'cursor-agent', 'cursor-agent -p {goal}', 'script', 'curl https://cursor.com/install -fsS | bash'],
  ['cline', 'Cline', 'cline', 'cline {goal}', 'npm', 'cline'],
  ['droid', 'Factory Droid', 'droid', 'droid exec {goal}', 'script', 'curl -fsSL https://app.factory.ai/cli | sh'],
  ['kilo', 'Kilo Code', 'kilocode', 'kilocode --auto {goal}', 'npm', '@kilocode/cli'],
  ['copilot', 'GitHub Copilot', 'copilot', 'copilot -p {goal}', 'npm', '@github/copilot'],
  ['qwen', 'Qwen Code', 'qwen', 'qwen -p {goal}', 'npm', '@qwen-code/qwen-code'],
  ['iflow', 'iFlow CLI', 'iflow', 'iflow -p {goal}', 'npm', '@iflow-ai/iflow-cli'],
  ['kiro', 'Kiro CLI', 'kiro-cli', 'kiro-cli chat --no-interactive {goal}', 'script', 'curl -fsSL https://cli.kiro.dev/install | bash'],
  ['antigravity', 'Antigravity', 'antigravity', 'antigravity chat {goal}', 'manual', 'Pasang manual dari antigravity.google lalu sesuaikan perintah run.'],
  ['goose', 'Goose', 'goose', 'goose run -t {goal}', 'script', 'curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash'],
  ['amp', 'Amp', 'amp', 'amp -x {goal}', 'npm', '@sourcegraph/amp'],
  ['crush', 'Crush', 'crush', 'crush run {goal}', 'npm', '@charmland/crush'],
  ['auggie', 'Auggie', 'auggie', 'auggie -p {goal}', 'npm', '@augmentcode/auggie'],
  ['vibe', 'Mistral Vibe', 'vibe', 'vibe -p {goal}', 'pip', 'mistral-vibe'],
  ['continue', 'Continue CLI', 'cn', 'cn -p {goal}', 'npm', '@continuedev/cli'],
];

export interface Plan {
  id: string; name: string; bin: string; run: string;
  method: Kind; command: string; supported: boolean;
  installed: boolean; path: string | null;
  needs: { tool: string; ok: boolean; hint: string }[];
  warn?: string; reason?: string;
}

/** Folder global npm bisa tidak writable (Linux tanpa sudo) -> pakai prefix di ~/.local agar tidak EACCES. */
let npmWritable: boolean | null = null;
async function npmPrefixWritable(): Promise<boolean> {
  if (npmWritable !== null) return npmWritable;
  const r = await runShort('npm config get prefix');
  try { fs.accessSync(r.out.split('\n').pop() || '/nonexistent', fs.constants.W_OK); npmWritable = true; } catch { npmWritable = false; }
  return npmWritable;
}

export const agentIds = () => CATALOG.map(c => c[0]);

export async function plan(id: string): Promise<Plan | null> {
  const c = CATALOG.find(x => x[0] === id);
  if (!c) return null;
  const [, name, bin, run, kind, spec] = c;
  const p: Plan = { id, name, bin, run, method: kind, command: '', supported: true, installed: false, path: null, needs: [] };
  p.path = which(bin); p.installed = !!p.path;
  const need = (tool: 'node' | 'python' | 'curl', ok: boolean) => { p.needs.push({ tool, ok, hint: ok ? '' : prereqHint(tool) }); return ok; };

  if (kind === 'npm') {
    p.supported = need('node', !!which('node') && !!which('npm'));
    const pre = !isWin && !isTermux && !(await npmPrefixWritable()) ? `NPM_CONFIG_PREFIX="${path.join(os.homedir(), '.local')}" ` : '';
    p.command = `${pre}npm i -g ${spec}`;
    if (pre) p.warn = 'Folder global npm tidak bisa ditulis tanpa sudo; agent dipasang ke ~/.local/bin.';
  } else if (kind === 'pip') {
    const py = which(isWin ? 'py' : 'python3') ? (isWin ? 'py' : 'python3') : which('python') ? 'python' : '';
    p.supported = need('python', !!py);
    if (!isWin && !isTermux && which('pipx')) p.command = `pipx install ${spec}`;
    else p.command = `${py || 'python3'} -m pip install ${isTermux ? '' : '--user '}${spec}`.replace('  ', ' ');
    if (!isTermux && !isWin && !which('pipx')) p.warn = 'Jika muncul "externally-managed-environment", pasang pipx lalu ulangi.';
  } else if (kind === 'script') {
    p.command = spec;
    if (isWin) {
      p.supported = false;
      p.reason = 'Skrip instalasi ini khusus Linux/macOS/Termux. Di Windows jalankan lewat WSL atau Git Bash.';
    } else {
      p.supported = need('curl', !!which('curl'));
      p.warn = 'Menjalankan skrip dari internet (curl | sh). Periksa perintah sebelum menyetujui.' +
        (isTermux ? ' Belum tentu semua binary kompatibel dengan Android/Termux.' : '');
    }
  } else {
    p.command = spec; p.supported = false; p.reason = spec;
  }
  return p;
}

export async function listPlans(): Promise<Plan[]> {
  return (await Promise.all(agentIds().map(plan))).filter((x): x is Plan => !!x);
}

export const envLabel = () => envKind;
