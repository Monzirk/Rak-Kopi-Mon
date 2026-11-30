# Rak Kopi — versi Cloudflare

Laman inventori biji kopi yang anda hos sendiri di Cloudflare Workers. Kawan-kawan buka tanpa akaun; anda log masuk dengan PIN untuk kemaskini.

- `public/index.html` — aplikasi (paparan Utama, Filter, Espresso, Semua, Katalog)
- `src/worker.js` — API kecil: data stok & gambar dalam Workers KV, log masuk PIN, imbasan label melalui API Claude
- `wrangler.jsonc` — konfigurasi; ruang KV dicipta automatik semasa deploy pertama

## 1. Sambungkan repo ke Cloudflare

1. Log masuk ke dashboard Cloudflare, pergi ke **Workers & Pages** dan tekan **Create**.
2. Pilih **Import a repository**, sambungkan GitHub, dan pilih repo `rak-kopi`.
3. Biarkan *Build command* kosong. *Deploy command*: `npx wrangler deploy`.
4. Tekan **Deploy**. Selepas siap, laman anda ada di `https://rak-kopi.<akaun-anda>.workers.dev`.

Setiap kali repo ini dikemaskini, Cloudflare deploy semula secara automatik.

## 2. Tetapkan rahsia (wajib)

Dalam Worker `rak-kopi` → **Settings** → **Variables and Secrets**, tambah sebagai jenis **Secret**:

| Nama | Nilai |
|---|---|
| `ADMIN_PIN` | PIN anda untuk log masuk (cth. 6 digit atau lebih) |
| `SESSION_SECRET` | Rentetan rawak panjang (40+ aksara). Jangan kongsi. |
| `ANTHROPIC_API_KEY` | Kunci API dari console.anthropic.com — untuk butang **Imbas gambar label** |

Tekan **Deploy** sekali lagi supaya rahsia berkuat kuasa. Model imbasan boleh ditukar dalam `wrangler.jsonc` (`SCAN_MODEL`).

## 3. Pindahkan data dari versi Claude

1. Buka laman baru, tekan **Log masuk pemilik** di bawah sekali, masukkan PIN.
2. Di Utama → **Sandaran data** → **Pulihkan**, pilih fail `rak-kopi-sandaran-….json`.
3. Tekan **Terbitkan**. Gambar akan dimuat naik ke Cloudflare satu per satu.

## Nota

- Data disimpan dalam Workers KV (kunci `state`). Setiap simpanan turut disalin ke `hist:<tarikh>` selama 90 hari sebagai sejarah.
- Teruskan guna **Muat turun sandaran** dan simpan fail ke Google Drive sebulan sekali.
- Domain sendiri: Worker → **Settings** → **Domains & Routes** → tambah domain yang diurus di Cloudflare.
- Selepas 5 PIN salah, log masuk dikunci 15 minit bagi IP itu.
