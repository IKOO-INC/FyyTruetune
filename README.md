# FyyTruetune

Aplikasi web gratis untuk mengubah **audio musik berdurasi penuh** menjadi not piano, grand staff, piano roll, perkiraan akor, dan file MIDI. Model AI dijalankan di browser pengguna — file audio tidak dikirim ke server.

## Cara kerja

1. Klik **Buat partitur → Unggah audio / MIDI**, lalu pilih **Dengan vokal** atau **Kurangi vokal**.
2. Browser mendekode audio, menurunkan sample rate ke 22,050 Hz, lalu menjalankan model neural **Spotify Basic Pitch** pada audio bertahap (44 detik per potongan dengan overlap untuk menjaga batas potongan).
3. Hasil not dari seluruh potongan digabungkan kembali dengan timestamp aslinya. Aplikasi memperkirakan tempo, kunci, akor per birama, lalu menata nada rendah/tinggi sebagai tangan kiri/kanan.
4. Partitur penuh durasi dan piano roll bisa digulir; pengguna dapat memutar, mengedit, mengubah tempo/kunci, dan mengekspor MIDI, MusicXML, PDF (cetak), atau JSON.

## Pilihan vokal

- **Dengan vokal**: menganalisis campuran audio yang berisi suara dan instrumen. Model mengeluarkan nada/pitch, bukan lirik teks.
- **Kurangi vokal**: mencoba pembatalan kanal tengah dengan selisih kiri–kanan (L−R). Ini hanya heuristik untuk audio stereo, **bukan** pemisahan stem AI; instrumen yang berada di tengah juga bisa ikut tereduksi. Pada sumber mono atau hampir mono, aplikasi kembali menganalisis campuran penuh dan memberi tahu pengguna.

## Fitur

- Unggah MP3, WAV, OGG, WebM/audio rekaman, atau MIDI; rekam mikrofon; lagu contoh; partitur kosong.
- Transkripsi polifonik AI di perangkat, sepanjang durasi file.
- Grand staff SVG dengan banyak sistem/birama, piano roll, label akor, keyboard, dan playhead tersinkron.
- Tempo, perkiraan kunci/akor, pemutaran synth, metronom, loop, speed control, edit not, transposisi, filter tangan, dan tingkat kesulitan.
- Ekspor MIDI, MusicXML, PDF melalui dialog cetak, dan JSON; proyek disimpan di localStorage.

## Batasan yang perlu diketahui

Basic Pitch adalah model transkripsi pitch polifonik umum, bukan pemisah instrumen/vokal atau pengenal lirik. Audio campuran padat, distorsi, drum, dan banyak instrumen dapat membuat not terlewat atau menghasilkan nada tambahan. Penataan tangan, tempo, kunci, dan akor adalah estimasi otomatis yang bisa diedit—bukan partitur studio yang dijamin sempurna. Untuk hasil terbaik, gunakan audio jernih dengan melodi yang terdengar jelas. Tidak ada server AI atau layanan transkripsi tautan; tautan YouTube/TikTok tidak diambil oleh aplikasi.

## Jalankan / build

Situs ini statis dan dapat di-host di Vercel tanpa server function. Model (`model/`) dan bundle (`ai-bundle.js`) harus ikut di-deploy.

```bash
npm install
npm run build:ai  # rebuild bundle AI setelah mengubah ai-entry.js
npm run check
```

Untuk preview lokal, jalankan server statis yang menyajikan file dari root repo. Pastikan `/model/model.json` dan shard model dapat diakses.

## Deploy ke Vercel

Impor repo GitHub di Vercel sebagai **Other / static site**, tanpa build command (bundle AI sudah disertakan). Tambahkan domain `fyy-truetune.vercel.app` pada Project Settings → Domains. Jika ingin build bundle saat deploy, gunakan `npm run build:ai` sebagai build command dan root output statis `.`.

## Lisensi AI

Bundle memakai **Spotify Basic Pitch** dan **TensorFlow.js**, keduanya Apache-2.0. Model Basic Pitch dilisensikan bersama paket upstream. Lihat `THIRD_PARTY_NOTICES.md`.
