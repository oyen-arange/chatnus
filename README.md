[README.md](https://github.com/user-attachments/files/35836691/README.md)
# ChatNUS: web + backend lokal (Node.js / TypeScript)

Frontend (`public/index.html`) dan backend (`src/`) berjalan dalam **satu proses** di `http://localhost:8787`.
Tidak ada dependensi runtime (hanya modul bawaan Node). Semua fitur yang butuh akses sistem ada di backend.

## Menjalankan

Syarat: **Node.js 18.17+** dan git.

```bash
git clone <url-repo-anda> chatnus && cd chatnus
npm install
npm start            # build TypeScript lalu jalankan server
# buka http://localhost:8787
```

| Lingkungan | Langkah tambahan |
|---|---|
| **Windows CMD / PowerShell** | `winget install OpenJS.NodeJS.LTS` (sekali), lalu perintah di atas. PowerShell sebagai shell terminal: `set NUS_SHELL=powershell` (CMD) / `$env:NUS_SHELL="powershell"` |
| **Linux / macOS** | perintah di atas |
| **Android Termux** | `pkg update && pkg install -y nodejs git` lalu perintah di atas. Buka `http://localhost:8787` di browser HP |

Pengembangan: `npm run dev` (tsx, auto-reload; opsional, tidak wajib di Termux). Tes: `npm test` (46 pemeriksaan end-to-end).
Token bridge: dibuat acak di `data/token.txt`, tampilkan dengan `npm run token`.
Bila halaman dibuka dari `localhost`, token **otomatis** terpasang di UI; dari perangkat lain tempel token manual.

## Struktur

```
package.json  tsconfig.json  .env.example  README.md
public/index.html            frontend (hasil patch scripts/patch-frontend.mjs)
scripts/patch-frontend.mjs   terapkan ulang patch pada index.html baru
scripts/smoke-test.mjs       tes end-to-end (server + provider palsu)
src/server.ts   router, static, keamanan masuk       src/http.ts     auth token, CORS, cek Origin/Host
src/logs.ts     Console Log (buffer + file + SSE)    src/exec.ts     Terminal: exec, job, run, pengaman
src/gateway.ts  Endpoint&Key, Combo, routing /v1     src/quota.ts    Quota Tracker (request + token / hari)
src/saver.ts    Token Saver (RTK/Caveman/Ponytail)   src/skills.ts   Skill: simpan, sisipkan, jalankan
src/agents.ts   katalog 23 agent + rencana per-OS    src/system.ts   deteksi OS/shell/PATH/prasyarat
src/files.ts    workspace, proxy, TTS forward        src/boot.ts     /nus-boot.js (config + state ke UI)
src/cli.ts      CLI: token | system | agents | install <id> | quota | skills
data/           (dibuat otomatis, di-ignore git) token, gateway.json (berisi API key, mode 0600), usage.json, skills.json, log, riwayat job
workspace/      folder kerja terminal & agent
```

## Pemetaan fitur → backend

| Fitur UI | Endpoint | Catatan |
|---|---|---|
| Console Log | `GET /logs?since=`, `GET /logs/stream` (SSE), `POST /logs/clear`, `GET /jobs?history=1` | log tahan restart; riwayat proses di `data/jobs.ndjson` |
| Combo | `POST /nus/sync`, `POST /v1/chat/completions` | strategi fallback / round / fusion, adapter vision & audio, agent CLI sebagai anggota combo |
| Endpoint & Key | `GET /v1/models`, `/v1/chat/completions` (Bearer `nus-…`), `POST /nus/sync` | API key provider tersimpan di backend, tidak dikirim ke klien lain |
| Quota Tracker | `GET /nus/status`, `GET /quota?days=14` | request, error, token masuk/keluar per provider & model (token diperkirakan bila provider tak mengirim `usage`) |
| Token Saver | disuntik di gateway; `POST /saver/compress` | statistik hemat karakter di `/nus/status` |
| Skill | `GET/PUT/POST/DELETE /skills`, `GET /skills/prompt`, `POST /skills/run` | header `X-Nus-Skills: all` atau `id1,id2` menyisipkan instruksi skill di `/v1`; skill dengan `run.cmd` bisa dieksekusi |
| Terminal | `POST /exec`, `/exec/start` → `/exec/poll` `/exec/cancel` `/exec/input`, `POST /run`, `/cwd`, `/files`, `/file`, `/write` | shell mengikuti OS (cmd / PowerShell / sh / bash Termux) |
| Install AI Agent | `GET /agents`, `GET /agents/plan?id=`, `POST /agents/install {id, confirm:true}` | tanpa `confirm` = dry-run. Perintah mengikuti OS: npm / pipx / pip / skrip; prasyarat yang kurang disertai perintah pasangnya |

Instal agent dari terminal tanpa browser: `npm run cli -- agents` lalu `npm run cli -- install claude`.

## Keamanan

- Default **hanya `127.0.0.1`**. Semua endpoint (kecuali `/ping`, file statis, `/nus-boot.js`, `/v1/*` ber-API-key) wajib `Authorization: Bearer <token>` (pembanding waktu-konstan).
- Tolak `Origin` asing (anti-CSRF) dan `Host` asing saat bind loopback (anti DNS-rebinding). Izinkan tambahan lewat `NUS_ORIGINS` / `NUS_ALLOWED_HOSTS`.
- `/nus-boot.js` hanya menyertakan token untuk klien loopback yang memuatnya dari **halaman yang sama** (`Sec-Fetch-Site: same-origin`), sehingga situs lain tidak bisa mencuri token.
- Pengaman perintah: `rm -rf /`·`~`·`*`, `mkfs`, `dd` ke disk, fork bomb, shutdown/reboot, format/hapus drive Windows diblokir (`NUS_UNSAFE=1` mematikan). `NUS_ALLOW_EXEC=0` mematikan semua eksekusi.
- **Ini bukan sandbox.** Siapa pun yang memegang token punya akses shell sebagai user Anda. Jangan buka `HOST=0.0.0.0` tanpa HTTPS/reverse proxy dan token kuat.

## Batasan yang perlu diketahui

- `index.html` masih memuat Tailwind, marked, highlight.js, pdf.js, dan font dari CDN: **perlu internet saat dibuka pertama kali** (cache browser membantu setelahnya). Untuk offline penuh, unduh pustaka itu ke `public/vendor/` dan ubah `src=` di `index.html`.
- Skill bawaan (Guru Sabar, dst.) hanya menyimpan status aktif di browser; teks instruksinya ada di kode UI, jadi backend baru menyisipkan skill yang punya `text` (skill buatan sendiri).
- Dev & tes dilakukan di Linux; Windows dan Termux diuji lewat simulasi/logika (deteksi shell, PATH, perintah), belum di perangkat sungguhan.
- Fitur TTS (`/fwd`) hanya meneruskan ke host di `TTS_HOSTS` (default `localhost:8788`).
