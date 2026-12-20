# FyyTruetune

Aplikasi gratis untuk membuat draf notasi piano dari audio musik berdurasi penuh. Hasilnya ditampilkan sebagai grand staff dan piano roll yang bisa digulir, diedit, dan diekspor.

## Cara kerja

1. Klik **Buat partitur → Unggah audio / MIDI**, lalu pilih **Dengan vokal** atau **Kurangi vokal**.
2. Audio didekode dan dianalisis di browser. Model **Spotify Basic Pitch** menghasilkan kandidat not polifonik per potongan 44 detik; potongan bertumpang tindih agar nada dekat batas tidak terpotong. Mode deteksi menghindari langkah fallback pitch yang rawan menambah not tanpa onset jelas. Audio asli tidak dikirim ke server.
3. **Logika Musik Fyy** (`music-engine.js`) membersihkan deteksi duplikat/lemah, mengestimasi BPM dari pulsa transien audio (atau onset not bila pulsa kurang yakin), membagi bass/tangan kiri dan melodi/tangan kanan, lalu menilai kandidat akor/kunci. Onset hanya digeser saat dekat grid 1/16; durasi not dari model tidak dikuantisasi ulang.
4. Hasil lengkap ditampilkan di grand staff dan piano roll. Pengguna dapat mengecek/mengeditnya lalu mengunduh MIDI, MusicXML full durasi, PDF cetak, atau JSON.

## Logika musik buatan Fyy

Mesin di `music-engine.js` adalah algoritme deterministik buatan proyek, bukan model AI generatif. Tahapannya:

- Normalisasi event dan deduplikasi pitch yang berdekatan.
- Pembuangan event terlalu pendek/sangat lemah dan filter konservatif untuk sebagian nada harmonik yang jelas-jelas lebih lemah dari fundamentalnya.
- Estimasi tempo dari envelope transien multi-band; hasil dengan confidence rendah tidak mengalahkan estimasi onset-not.
- Kuantisasi lembut hanya pada onset yang dekat dengan grid; **durasi not dipertahankan** dari estimasi model, tidak dibulatkan ke grid.
- Pemisahan bass/tangan kiri dan register atas/tangan kanan, dibantu cluster akor serentak serta kontinuitas; fingering tidak dikarang otomatis.
- Estimasi kunci berbasis profil pitch-class dan pemilihan akor per birama berdasarkan nada akor, nada bass, dan kemiripan antarbirama.

Algoritme ini membuat hasil lebih terstruktur, tetapi tidak dapat memulihkan sumber instrumen yang memang saling tumpang tindih.

## Pilihan vokal

- **Dengan vokal**: AI menganalisis campuran berisi vokal dan instrumen. Model mendeteksi pitch, **bukan** kata/lirik.
- **Kurangi vokal**: mencoba pembatalan kanal tengah dengan selisih kiri–kanan (L−R). Ini bukan pemisah stem; instrumen di tengah juga dapat tereduksi. Pada sumber mono/hampir mono, aplikasi kembali ke campuran penuh.

## Fitur

- Unggah MP3, WAV, OGG, WebM/audio rekaman, atau MIDI; rekam mikrofon; lagu contoh; partitur kosong.
- Transkripsi polifonik AI lokal, sepanjang durasi audio.
- Grand staff SVG banyak sistem/birama, piano roll, label akor, keyboard, dan playhead.
- Piano roll hanya menggambar area yang sedang terlihat; pemutar synth menjadwalkan nada bertahap agar lagu panjang tidak memuat semua suara sekaligus.
- Perkiraan tempo/kunci/akor, pemutaran synth, metronom, loop, speed control, edit not, transposisi, filter tangan, dan tingkat kesulitan.
- Ekspor MIDI format multi-track (tempo, melodi/tangan kanan, bass/tangan kiri), MusicXML, PDF via cetak, dan JSON; proyek disimpan di localStorage.

## Batasan yang perlu diketahui

Basic Pitch mendeteksi pitch polifonik, tetapi bukan pemisah stem instrumen/vokal atau transcriber lirik. Audio master yang padat, drum, distorsi, dan banyak instrumen bisa menyebabkan nada hilang atau nada tambahan. Aplikasi ini belum dapat menjamin akurasi 90% untuk lagu campuran; pembagian tangan, tempo, kunci, akor, dan durasi tetap merupakan estimasi, bukan partitur studio yang dijamin benar. Gunakan hasil sebagai draf dan cocokkan dengan audio asli. Tautan YouTube/TikTok tidak diambil oleh aplikasi.

## Jalankan dan tes

```bash
npm install
npm run build:ai  # rebuild bundle AI setelah mengubah ai-entry.js
npm run check
npm test          # unit test logika musik dengan data sintetis
```

Situs statis bisa di-host di Vercel tanpa server function. Sertakan `music-engine.js`, `ai-bundle.js`, `model/model.json`, dan shard model saat deploy.

## Lisensi AI

Bundle memakai **Spotify Basic Pitch** dan **TensorFlow.js**, keduanya Apache-2.0. Model Basic Pitch dilisensikan bersama paket upstream. Lihat `THIRD_PARTY_NOTICES.md`.
