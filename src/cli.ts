#!/usr/bin/env node
import readline from 'readline';
import { TOKEN, PORT } from './config';
import { sysInfo, spawnShell } from './system';
import * as agents from './agents';
import * as quota from './quota';
import * as skills from './skills';

const [cmd, ...args] = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const pos = args.filter(a => !a.startsWith('-'));

const HELP = `ChatNUS CLI
  npm run cli -- token                 tampilkan token bridge
  npm run cli -- system                info OS, shell, alat terpasang
  npm run cli -- agents                daftar AI agent + status + rencana instalasi untuk OS ini
  npm run cli -- install <id> [--yes]  pasang agent (tanpa --yes akan meminta konfirmasi)
  npm run cli -- quota                 pemakaian request/token hari ini
  npm run cli -- skills                daftar skill tersimpan`;

async function confirm(q: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(ok => rl.question(q + ' [y/N] ', a => { rl.close(); ok(/^y(es)?$/i.test(a.trim())); }));
}

async function main() {
  switch (cmd) {
    case 'token': console.log(TOKEN); break;
    case 'system': console.log(JSON.stringify(sysInfo(), null, 2)); break;
    case 'agents': {
      console.log(`Lingkungan: ${sysInfo().env}\n`);
      for (const p of await agents.listPlans()) {
        const st = p.installed ? 'terpasang' : p.supported ? 'siap dipasang' : 'tidak bisa otomatis';
        console.log(`${p.id.padEnd(16)} ${p.name.padEnd(18)} ${st.padEnd(20)} ${p.supported ? p.command : p.reason || ''}`);
      }
      break;
    }
    case 'install': {
      const pl = await agents.plan(pos[0] || '');
      if (!pl) { console.error('Agent tidak dikenal. Lihat: npm run cli -- agents'); process.exitCode = 1; break; }
      if (!pl.supported) {
        console.error(pl.reason || 'Prasyarat belum terpasang:');
        pl.needs.filter(n => !n.ok).forEach(n => console.error(`  - ${n.tool}: ${n.hint}`));
        process.exitCode = 1; break;
      }
      console.log(`${pl.name}\n  $ ${pl.command}${pl.warn ? '\n  ! ' + pl.warn : ''}`);
      if (!flag('--yes') && !(await confirm('Jalankan perintah ini?'))) { console.log('Dibatalkan.'); break; }
      const p = spawnShell(pl.command, { stdio: 'inherit' });
      await new Promise<void>(ok => p.on('close', c => { process.exitCode = c ?? 1; ok(); }));
      const after = (await agents.plan(pl.id))!;
      console.log(after.installed ? `\n✓ ${pl.bin} terdeteksi di ${after.path}` : `\n✗ ${pl.bin} belum ada di PATH. Buka ulang terminal lalu coba lagi.`);
      break;
    }
    case 'quota': {
      const s = quota.status();
      if (!Object.keys(s.use).length) console.log('Belum ada pemakaian hari ini.');
      for (const [p, v] of Object.entries<any>(s.use)) console.log(`${p.padEnd(14)} ${v.n} req, ${v.err} gagal, ${v.tin} token masuk, ${v.tout} token keluar`);
      console.log(`Token Saver: ${s.ts.req} request, hemat ${s.ts.saved} karakter dari ${s.ts.orig}`);
      break;
    }
    case 'skills': {
      const a = skills.getAll();
      if (!a.items.length) console.log('Belum ada skill.');
      a.items.forEach(s => console.log(`${s.on === false ? '[ ]' : '[x]'} ${s.id.padEnd(14)} ${s.name || ''}${s.run ? '  (bisa dijalankan)' : ''}`));
      break;
    }
    default: console.log(HELP + `\n\nServer: npm start (http://localhost:${PORT})`);
  }
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
