#!/usr/bin/env node
// Menyesuaikan index.html asli agar bicara dengan backend lokal ChatNUS (same-origin).
// Pemakaian:  node scripts/patch-frontend.mjs <index.html-asli> [keluaran=public/index.html]
// Aman dijalankan ulang pada index.html baru: tiap patch diverifikasi jumlah kemunculannya.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2], out = process.argv[3] || path.join(root, 'public', 'index.html');
if (!src) { console.error('Pemakaian: node scripts/patch-frontend.mjs <index.html-asli> [keluaran]'); process.exit(1); }

let h = fs.readFileSync(src, 'utf8');
const log = [];
function sub(name, from, to, expect = 1) {
  const n = typeof from === 'string' ? h.split(from).length - 1 : (h.match(from) || []).length;
  if (n === 0 && /^(opsional)/.test(name)) { log.push(`- ${name}: tidak ditemukan (dilewati)`); return; }
  if (n !== expect) { console.error(`GAGAL "${name}": ditemukan ${n}x, diharapkan ${expect}x. index.html berbeda dari versi yang dikenal.`); process.exit(2); }
  h = typeof from === 'string' ? h.split(from).join(to) : h.replace(from, to);
  log.push(`✓ ${name} (${n}x)`);
}
const NB = "(window.NUS_BOOT&&NUS_BOOT.url)||'http://localhost:8787'", NT = "(window.NUS_BOOT&&NUS_BOOT.token)||''";

// 1. Skrip bridge tertanam (±27 KB, token bawaan ikut bocor) diganti penunjuk ke backend baru.
sub('skrip bridge tertanam -> stub', /<script type="text\/plain" id="ib-server-src">[\s\S]*?<\/script>/,
  `<script type="text/plain" id="ib-server-src">
#!/usr/bin/env node
// Bridge ChatNUS kini menjadi proyek Node.js/TypeScript (git clone).
// Jalankan di folder proyek:  npm install  lalu  npm start
console.log('Jalankan "npm start" di folder proyek ChatNUS (hasil git clone).');
</script>`);

// 2. Muat konfigurasi backend paling awal (setelah migrasi instabox_* dan sebelum Tailwind/aplikasi).
sub('muat /nus-boot.js', '<!-- Tailwind CSS -->', '<script src="/nus-boot.js"></script>\r\n\r\n  <!-- Tailwind CSS -->');

// 3. Default URL/token bridge -> backend lokal (bukan localhost:8787 + token bawaan).
sub('default bridge (Gateway & Install Agent)', "url:'http://localhost:8787',tok:'ib_8f4a92c1e7b30d56a29f4e18c70b3d62'", `url:${NB},tok:${NT}`, 2);
sub('default server sendiri (DEF_URL/DEF_TOK)',
  "const DEF_URL='https://8787-agra2dvxkvn426jyzfw7snsbzy.instabox.tech',DEF_TOK='ib_d3f49f286ed9c0dc7905460835136802';",
  `const DEF_URL=${NB},DEF_TOK=${NT};`);
sub('terminal: URL VPS pihak ketiga -> lokal', "const RURL='https://8787-agra2dvxkvn426jyzfw7snsbzy.instabox.tech';", `const RURL=${NB};`);
sub('terminal: migrasi sekali (rmv 2) + token', 'if(S().rmv!==1){S().remote=RURL;S().rmv=1;B.sv()}', `if(S().rmv!==2){S().remote=RURL;S().rtoken=${NT}||S().rtoken||'';S().rmv=2;B.sv()}`);
sub('terminal: buang token fallback lemah', "(s.rtoken||'cemplokmakan')", "(s.rtoken||'')");
sub('terminal: jangan timpa Authorization yang sudah ada',
  'if(r&&url.startsWith(r)){o=Object.assign({},o);', 'if(r&&url.startsWith(r)&&!(o&&o.headers&&(o.headers.Authorization||o.headers.authorization))){o=Object.assign({},o);');

// 4. Simpan state UI (Endpoint & Key, Combo, dst.) di backend agar pulih di browser/perangkat baru.
sub('sync: kirim state klien', 'const body={providers:P,keys:G.keys.map(k=>k.k),',
  "const body={client:{gw:Object.assign({},G,{tok:''})},providers:P,keys:G.keys.map(k=>k.k),");
sub('Console Log: auto-sambung ke port berapa pun', '127\\.0\\.0\\.1):8787$/i.test(clNorm(G.url))', '127\\.0\\.0\\.1):\\d+$/i.test(clNorm(G.url))');

// 5. Install agent: perintah install mengikuti OS yang terdeteksi backend (/agents/plan).
sub('install agent: rencana per-OS', 'st.info=x.j;',
  "st.info=x.j;try{const pl=await bx('/agents/plan?id='+encodeURIComponent(id));if(pl.r.ok&&pl.j.command&&pl.j.supported!==false)st.cmd=pl.j.command}catch(e){}");

// 6. Teks bantuan + default VPS pihak ketiga lainnya.
sub('opsional teks: node chatnus-server.js', 'node chatnus-server.js', 'npm start', h.split('node chatnus-server.js').length - 1);
sub('opsional teks: unduh bridge', 'unduh lewat menu Plugin &gt; Server Sendiri', 'dari folder proyek hasil git clone', h.split('unduh lewat menu Plugin &gt; Server Sendiri').length - 1);
for (const u of ['https://11434-agq7y7vjykplezojspm3uax7zy.instabox.tech', 'https://11434-agq7hkhociec6qi73i6sj3s2l4.instabox.tech'])
  sub('Ollama default -> localhost', `'${u}'`, "'http://localhost:11434'", h.split(`'${u}'`).length - 1);
sub('router default -> localhost', "routerUrl: 'https://3000-agracia42y65m3j7imgf2dkrqa.instabox.tech'", "routerUrl: 'http://localhost:3000'");
sub('TTS default -> localhost', "const DEF='https://8788-agrbflbw76m6bc5ouigdfm73um.instabox.tech'", "const DEF='http://localhost:8788'");

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, h);
console.log(log.join('\n'));
const left = (h.match(/instabox\.tech/g) || []).length;
console.log(`\nTulis ${out} (${(h.length / 1024).toFixed(0)} KB). Sisa referensi instabox.tech: ${left} (OLD_DEF untuk deteksi migrasi saja).`);
