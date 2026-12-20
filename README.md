# FyyTruetune — Transkripsi Musik Gratis

Versi gratis & tanpa batas dari tools transkripsi audio → partitur, terinspirasi
layout editor Songscription (sidebar proyek, panel tools, paranada, piano roll,
keyboard, asisten Annie). Semua diproses **langsung di browser** — tanpa server,
tanpa bayar, tanpa watermark.

## Fitur
- **Buat partitur**: unggah MP3/WAV/OGG/MID, rekam mikrofon, lagu contoh, atau partitur kosong
- **Transkripsi otomatis**: deteksi nada (autokorelasi) → piano roll + paranada SVG
- **Baca / Edit**: klik piano roll untuk menambah not, Delete untuk menghapus
- **Putar**: synth piano Web Audio, metronom, loop, kecepatan 0.5×–2×, tempo & kunci
- **Tools**: Bagikan (salin tautan), Transkripsi ulang, Tambah lirik, Transposisi ±1/±2,
  rating bintang, tingkat kesulitan (Pemula/Menengah/Mahir), filter tangan kiri/kanan
- **Unduh gratis**: MIDI (.mid), Partitur PDF (cetak), MusicXML, proyek JSON
- **Annie AI**: asisten chat lokal untuk perintah cepat
- Proyek tersimpan di `localStorage`

## Deploy ke Vercel (fyy-truetune.vercel.app)
1. Push repo ini ke GitHub
2. Di [vercel.com](https://vercel.com) → Add New → Project → pilih repo
3. Framework: **Other** (static, tanpa build) — tidak perlu isi build command
4. Deploy → atur domain `fyy-truetune.vercel.app` di Settings → Domains

Atau via CLI:
```bash
npm i -g vercel
vercel --prod
```

## Catatan
Deteksi nada berjalan lokal dan cocok untuk melodi/piano sederhana. Untuk hasil
terbaik gunakan audio piano solo yang jernih.
