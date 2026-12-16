/**
 * Konverter laporan text-mode (Stimulsoft export -> teks siap cetak).
 *
 * FILE INI ADA DUA SALINAN YANG HARUS BYTE-IDENTIK:
 *   emklnew-nest/src/common/report/mrt-converter.js  — merakit byte cetaknya
 *   emklnew-next/lib/utils/mrt-converter.js          — pratinjau di designer
 *
 * Byte cetak dirakit di backend karena template .mrt memang tinggal di sana;
 * pratinjau dirakit di browser supaya tiap geseran komponen di designer tidak
 * perlu bolak-balik ke server. Kalau salah satu sisi diubah, SALIN ULANG
 * seluruh file ke sisi lain dan naikkan MRT_CONVERTER_VERSION — designer
 * membandingkan versinya dan memperingatkan kalau keduanya menyimpang.
 *
 * Sengaja .js, bukan .ts, supaya bisa disalin apa adanya tanpa diterjemahkan.
 * Di backend file ini didaftarkan sebagai asset di nest-cli.json (tanpa itu
 * tidak ikut ter-copy ke dist); di frontend tipenya ada di mrt-converter.d.ts.
 */

/**
 * PENANDA BARIS CADANGAN (line keeper) — ditulis langsung di template .mrt.
 *
 *   @K -> "baris ini memang ada, isinya sengaja kosong"
 *
 * Sekeluarga dengan @B/@I/@U: niat desain dititipkan sebagai teks biasa, karena
 * export Text tidak punya jalur lain untuk membawanya.
 *
 * Kapan perlu: komponen yang tingginya HARUS tetap berapa pun panjang datanya.
 * Ruang kosong yang disediakan lewat tinggi komponen saja tidak bisa
 * diandalkan — kalau isinya cuma mengisi sebagian, sisa barisnya keluar sebagai
 * spasi murni dan ikut dirapatkan collapseEmptyLines, jadi blok di bawahnya
 * naik sebaris. Dengan @K baris cadangan itu punya isi, sehingga dia diperlakukan
 * sebagai baris berisi di seluruh tahap converter dan tidak pernah hilang.
 *
 * Cara pakai di MRT — tempel newline + @K di LUAR kurung kurawal, sebanyak
 * (N-1) kali. Tinggi terkunci N = jumlah @K + 1:
 *
 *   "Value": "{data.terbilang}\n@K"        -> selalu 2 baris
 *   "Value": "{data.catatan}\n@K\n@K"      -> selalu 3 baris
 *
 * Isi pendek -> @K mengisi sisa barisnya; isi panjang -> baris hasil wrap
 * MEMAKAN jatah @K (lihat settleKeeperBlocks). Dua-duanya mendarat di N baris.
 *
 * JANGAN andalkan properti komponen untuk memotongnya. MaxNumberOfLines dan
 * CanGrow sama sekali TIDAK berpengaruh di export Text — sudah diuji langsung
 * dengan engine-nya: MaxNumberOfLines 6 vs 2, CanGrow true vs false, dan tinggi
 * ClientRectangle 1 vs 2 baris semuanya mengeluarkan teks yang sama persis.
 * Export Text menulis SELURUH teks hasil render ke grid karakter tanpa peduli
 * tinggi rect komponen, jadi pemotongannya memang harus dikerjakan di sini.
 *
 * Di converter penanda ini cuma perlu bertahan hidup sampai semua tahap yang
 * menghitung baris selesai (zip, settle, collapse, normalize) — sesudah itu
 * stripKeepers menggantinya dengan spasi selebar aslinya.
 */
/**
 * Dinaikkan setiap kali isi converter berubah. Backend mengirimkannya bersama
 * template, dan designer memperingatkan kalau salinan browsernya beda versi —
 * tanpa itu pratinjau bisa diam-diam menggambar hasil yang bukan hasil cetak.
 */
const MRT_CONVERTER_VERSION = 1;

const KEEPER_TOKEN = /@[kK]/g;
const hasKeeper = (line) => /@[kK]/.test(line);
/** Baris CADANGAN: isinya cuma penanda @K (boleh diapit spasi / pemisah '|'). */
const isReserveLine = (line) =>
  hasKeeper(line) && /^[\s|]*(?:@[kK][\s|]*)+$/.test(line);

const HORIZONTAL = new Set([
  0x2500, 0x2501, 0x2504, 0x2505, 0x2508, 0x2509, 0x254c, 0x254d, 0x2550,
  0x2574, 0x2576
]);
const VERTICAL = new Set([
  0x2502, 0x2503, 0x2506, 0x2507, 0x250a, 0x250b, 0x254e, 0x254f, 0x2551,
  0x2575, 0x2577
]);

function sealRuleLines(text) {
  return text
    .split('\n')
    .map((line) => {
      if (!/-{4,}/.test(line)) return line;
      const eq = (line.match(/-/g) || []).length;
      const foreign = (line.match(/[^-|\s]/g) || []).length;
      if (foreign >= eq) return line;
      return line.replace(/-[^-|]+(?=-)/g, (seg) => '-'.repeat(seg.length));
    })
    .join('\n');
}

function cleanBorders(text) {
  const replaced = text.replace(/[─-╿]/g, (ch) => {
    const code = ch.codePointAt(0);
    if (HORIZONTAL.has(code)) return '-';
    if (VERTICAL.has(code)) return '|';
    return '-';
  });
  return sealRuleLines(replaced);
}

function replaceBorderChars(text) {
  const cleaned = text.replace(/[\x00-\x09\x0B\x0E-\x1F]/g, '');
  return cleanBorders(cleaned);
}

function countLines(text) {
  if (!text) return 0;
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n')
    ? normalized.slice(0, -1)
    : normalized;
  if (trimmed.length === 0) return 0;
  return trimmed.split('\n').length;
}

function appendEject(text, linesPerPage) {
  if (!text || !linesPerPage || linesPerPage <= 0) return text;
  const remainder = countLines(text) % linesPerPage;
  const withTrailingNewline = text.endsWith('\n') ? text : text + '\n';
  if (remainder === 0) return withTrailingNewline;
  return withTrailingNewline + '\x0C';
}

const ESC = '\x1B';

function buildPageLengthPreamble(linesPerPage) {
  if (!linesPerPage || linesPerPage <= 0 || linesPerPage > 127) return '';
  return ESC + '@' + ESC + '2' + ESC + 'C' + String.fromCharCode(linesPerPage);
}

function buildResetSuffix() {
  return ESC + '@';
}

const DC2 = '\x12'; // batalkan condensed
const SI = '\x0F'; // aktifkan condensed

/**
 * Mode CPI (character per inch) untuk printer dot-matrix ESC/P.
 *
 *   escape -> kode yang dikirim di awal halaman untuk memilih pitch-nya.
 *   actual -> CPI sebenarnya, dipakai menghitung zoomX export text.
 *
 * Catatan printer: ESC g (15 CPI) hanya ada di ESC/P 2, yaitu printer 24-pin
 * (LQ-2190 dsb). Di printer 9-pin (LX-310 dsb) 15 CPI tidak tersedia — pakai
 * 17 (condensed pica, 17.14 CPI) sebagai gantinya.
 */
const CPI_MODES = {
  10: { escape: ESC + 'P' + DC2, actual: 10 }, // pica
  12: { escape: ESC + 'M' + DC2, actual: 12 }, // elite
  15: { escape: ESC + 'g' + DC2, actual: 15 }, // ESC/P 2 saja
  17: { escape: ESC + 'P' + SI, actual: 17.14 }, // pica + condensed
  20: { escape: ESC + 'M' + SI, actual: 20 } // elite + condensed
};

/**
 * zoomX untuk StiTxtExportSettings supaya grid karakter hasil export TEXT sama
 * rapatnya dengan pitch printer.
 *
 * Export text Stimulsoft memakai lebar sel 9.7/zoomX (satuan 1/100 inch), jadi
 * zoomX = 1 berarti 10.31 CPI. Supaya jadi N CPI: 9.7/zoomX = 100/N, alias
 * zoomX = 0.097 * N. Lebar kertasnya tidak berubah — yang berubah cuma jumlah
 * kolom karakter yang dipakai menutup jarak mm yang sama, jadi MRT-nya tetap.
 */
function cpiToZoomX(cpi) {
  const mode = CPI_MODES[Math.round(cpi)];
  const actual = mode ? mode.actual : cpi;
  if (!actual || actual <= 0) return 1;
  return Number((0.097 * actual).toFixed(4));
}

/** Escape code pemilih CPI yang disisipkan di awal tiap halaman. */
function buildCpiPrefix(cpi) {
  const mode = CPI_MODES[Math.round(cpi)];
  return mode ? mode.escape : '';
}

/** Pecah teks jadi per halaman berdasarkan Form Feed (FF = akhir halaman). */
function splitFormFeedPages(text) {
  const pages = String(text == null ? '' : text).split('\f');
  while (pages.length > 1 && /^\s*$/.test(pages[pages.length - 1])) pages.pop();
  return pages;
}

/**
 * Susun SATU stream cetak dari BEBERAPA hasil export text yang isinya sama tapi
 * beda CPI. Halaman ke-i diambil dari varian ke-(i mod jumlah varian), lalu
 * diberi escape code CPI-nya sendiri — jadi halaman 1 = 10 CPI, halaman 2 =
 * 12 CPI, halaman 3 = 15 CPI, halaman 4 balik ke 10 CPI, dan seterusnya.
 *
 * Kenapa harus digabung di sini: satu export Stimulsoft cuma bisa punya satu
 * zoomX untuk seluruh dokumen, jadi CPI campur tidak bisa didapat dari sekali
 * export. Yang dibutuhkan tetap satu MRT — cukup export-nya yang diulang.
 *
 * `variants` = [{ cpi, text }] dengan `text` yang SUDAH lewat convertReportText
 * TANPA linesPerPage (preamble-nya ditempel di sini, sekali saja di paling
 * depan). Jumlah halaman tiap varian pasti sama karena zoomY tidak diubah.
 *
 * options.linesPerPage -> page length ESC C. Satuannya BARIS, jadi tidak
 *                         terpengaruh CPI dan tetap sama untuk semua halaman.
 * options.escapeCodes  -> false = hasil bersih tanpa kode kontrol hexa (mode
 *                         download/cek isi); beda CPI tetap terlihat dari lebar
 *                         kolom tiap halaman. Default: ikut linesPerPage.
 */
function interleaveCpiPages(variants, options) {
  const opts = options || {};
  const list = (variants || []).filter(
    (v) => v && typeof v.text === 'string' && v.text.length > 0
  );
  if (list.length === 0) return '';

  const linesPerPage = opts.linesPerPage;
  const useEscapeCodes =
    opts.escapeCodes !== undefined ? !!opts.escapeCodes : linesPerPage > 0;

  const paged = list.map((v) => splitFormFeedPages(v.text));
  const pageCount = paged.reduce((max, p) => Math.max(max, p.length), 0);
  const endsWithEject = /\f\s*$/.test(list[0].text);

  if (paged.some((p) => p.length !== pageCount)) {
    console.warn(
      'interleaveCpiPages: jumlah halaman antar varian CPI tidak sama',
      paged.map((p) => p.length)
    );
  }

  const out = [];
  for (let i = 0; i < pageCount; i++) {
    const idx = i % list.length;
    // Fallback ke varian pertama kalau ada varian yang kekurangan halaman.
    const body = paged[idx][i] != null ? paged[idx][i] : paged[0][i] || '';
    out.push((useEscapeCodes ? buildCpiPrefix(list[idx].cpi) : '') + body);
  }

  let joined = out.join('\f');
  if (endsWithEject) joined += '\f';

  if (!useEscapeCodes || !linesPerPage || linesPerPage <= 0) return joined;
  return buildPageLengthPreamble(linesPerPage) + joined + buildResetSuffix();
}

function moveFormFeedAfterFooter(text) {
  return text.replace(
    /\f([ \t\r\n]*?)(-{4,})(?=[ \t]*(?:\r?\n|$))/g,
    (_m, gap, footer) => gap + footer + '\x0C'
  );
}

/**
 * SMART ZIPPER (Penyatu Baris)
 */
function zipStaggeredLines(text) {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  const out = [];

  let i = 0;
  while (i < lines.length) {
    let current = lines[i];

    if (/^[ \t\r]*$/.test(current)) {
      out.push(current);
      i++;
      continue;
    }

    while (i + 1 < lines.length) {
      let next = lines[i + 1];

      if (/^[ \t\r]*$/.test(next)) break;
      // Baris cadangan @K tidak boleh dilebur ke baris di atasnya — kalau
      // dilebur, baris yang mau dijaga justru hilang. Ini bukan teori: penanda
      // yang mendarat di kolom kosong (mis. field rata-kanan) memang tidak
      // menabrak apa pun, jadi tanpa penjaga ini dia pasti ikut ter-zip.
      if (hasKeeper(current) || hasKeeper(next)) break;
      if (current.includes('|') || next.includes('|')) break;
      if (/-{4,}/.test(current) || /-{4,}/.test(next)) break;

      let canZip = true;
      const len = Math.max(current.length, next.length);

      for (let j = 0; j < len; j++) {
        const c1 = current[j] || ' ';
        const c2 = next[j] || ' ';
        if (c1 !== ' ' && c2 !== ' ') {
          canZip = false;
          break;
        }
      }

      if (canZip) {
        let merged = '';
        for (let j = 0; j < len; j++) {
          const c1 = current[j] || ' ';
          const c2 = next[j] || ' ';
          merged += c1 !== ' ' ? c1 : c2;
        }
        current = merged;
        i++;
      } else {
        break;
      }
    }
    out.push(current);
    i++;
  }
  return out.join('\n');
}

/**
 * BARIS CADANGAN DIMAKAN OLEH BARIS HASIL WRAP.
 *
 * Tanpa tahap ini @K cuma bisa MENAMBAH baris, tidak pernah mengurangi — jadi
 * komponen yang dikunci 2 baris keluar 2 baris saat datanya pendek tapi 3 baris
 * saat datanya ter-wrap. Itu bukan tinggi tetap, cuma "selalu satu baris lebih
 * tinggi dari isinya".
 *
 * Aturannya satu kalimat: BARIS PERTAMA blok memang jatahnya isi, setiap baris
 * berikutnya memakan satu @K. Jadi tinggi blok = jumlah @K + 1, berapa pun
 * panjang datanya:
 *
 *   isi 1 baris + 1 @K -> 1 + 1 = 2 baris   (@K dipakai sebagai baris kosong)
 *   isi 2 baris + 1 @K -> 2 + 0 = 2 baris   (@K dimakan baris wrap, dibuang)
 *   isi 2 baris + 2 @K -> 2 + 1 = 3 baris   (satu @K dimakan, satu tersisa)
 *
 * Batas blok: rentetan baris bersebelahan yang isinya dimulai di KOLOM yang sama
 * dengan baris @K, berhenti di baris kosong, garis '----', atau baris bertanda
 * '|'. Yang dibandingkan posisi kolom isinya, BUKAN indent barisnya — satu baris
 * keluaran export bisa memuat komponen lain di sebelah kirinya (lihat
 * carriesBlock). Batas seketat ini dipakai supaya komponen lain yang kebetulan
 * berdekatan tidak ikut terhitung sebagai isi blok — konsekuensinya komponen
 * yang dikunci harus berdiri sendiri di kolomnya, tidak menempel rapat di
 * bawah/atas baris teks lain yang kolom isinya kebetulan sama.
 *
 * Kalau isinya masih lebih tinggi dari jatah (mis. wrap jadi 3 baris padahal @K
 * cuma 1), semua @K dibuang dan sisa barisnya DIBIARKAN. Blok memang jadi lebih
 * tinggi dari desain, tapi tidak ada teks yang hilang diam-diam — kalau ini
 * kejadian, yang perlu dibereskan panjang datanya (mis. Substring di template),
 * bukan hasil cetaknya.
 *
 * Harus jalan SEBELUM collapseEmptyLines: begitu baris cadangan yang kelebihan
 * dibuang di sini, sisa blok jadi baris berisi semua, jadi tahap perapatan tidak
 * punya apa pun lagi untuk ditebak di sekitar situ.
 */
function settleKeeperBlocks(text) {
  // Baris dibiarkan apa adanya (termasuk \r kalau ada) — tahap ini cuma
  // MEMBUANG baris, tidak pernah menulis ulang isinya.
  const lines = text.split('\n');
  if (!lines.some(isReserveLine)) return text;

  const indentOf = (line) => line.length - line.replace(/^[ \t]*/, '').length;
  // Pembatas blok: baris kosong, garis pemisah, dan baris tabel.
  const isBoundary = (line) =>
    /^[ \t\r]*$/.test(line) || /-{4,}/.test(line) || line.includes('|');

  /**
   * Apakah baris ini membawa isi blok yang jangkarnya di kolom `col`?
   *
   * SENGAJA bukan sekadar indentOf(line) === col. Satu baris keluaran export
   * Text bisa memuat DUA komponen sekaligus: label di kolom kiri + nilainya di
   * kolom tengah (mis. "Terbilang" komponen sendiri, angka terbilangnya
   * komponen lain di sebelahnya). Indent baris itu jadi milik LABEL, jadi kalau
   * dibandingkan mentah-mentah baris PERTAMA blok tidak pernah diakui sebagai
   * anggota blok — tingginya kurang hitung satu, jatah @K tidak pernah termakan
   * baris wrap, dan komponen yang dikunci 2 baris keluar 3 baris begitu datanya
   * ter-wrap. Yang dicari di sini posisi kolom isinya, bukan indent barisnya.
   *
   * Toleransi 1 kolom: export memetakan posisi render tiap baris ke grid
   * karakter satu per satu, jadi baris hasil wrap kadang mendarat 1 kolom
   * meleset dari baris pertamanya walaupun komponennya sama persis.
   */
  const SLACK = 1;
  const carriesBlock = (line, col) => {
    for (let c = Math.max(0, col - SLACK); c <= col + SLACK; c++) {
      const ch = line[c];
      if (ch === undefined || ch === ' ' || ch === '\t' || ch === '\r')
        continue;
      // Harus AWAL kata. Kalau kolom kirinya terisi, yang lewat di jangkar itu
      // badan teks komponen lain — bukan isi blok ini.
      const prev = c > 0 ? line[c - 1] : ' ';
      return prev === ' ' || prev === '\t' ? c : -1;
    }
    return -1;
  };

  const dropped = new Array(lines.length).fill(false);
  const claimed = new Array(lines.length).fill(false);

  for (let i = 0; i < lines.length; i++) {
    if (claimed[i] || !isReserveLine(lines[i])) continue;

    const indent = indentOf(lines[i]);
    const sameBlock = (line) =>
      !isBoundary(line) && carriesBlock(line, indent) !== -1;

    let start = i;
    while (start > 0 && sameBlock(lines[start - 1])) start--;
    let end = i;
    while (end + 1 < lines.length && sameBlock(lines[end + 1])) end++;

    const reserves = [];
    for (let j = start; j <= end; j++) {
      claimed[j] = true;
      if (isReserveLine(lines[j])) reserves.push(j);
    }

    // Tinggi yang dituju = jumlah @K + 1 (satu baris jatah isi).
    let surplus = end - start + 1 - (reserves.length + 1);
    // Yang dibuang selalu baris cadangan, dari yang paling bawah.
    for (let k = reserves.length - 1; k >= 0 && surplus > 0; k--, surplus--) {
      dropped[reserves[k]] = true;
    }
  }

  return lines.filter((_, i) => !dropped[i]).join('\n');
}

/**
 * Rapatkan deret baris "kosong" beruntun dengan Heuristik Pintar 2.0.
 * Mengelola ruang kosong murni DAN ruang kosong di dalam grid tabel.
 *
 * options.preserveTableBlanks:
 *   - false / kosong (default): SEMUA baris kosong di dalam tabel (sel yang
 *     isinya hanya '|' dan spasi) ikut dirapatkan — rentetan >= 2 disisakan 1
 *     baris, rentetan tunggal dibuang. Cocok untuk tampilan ringkas.
 *   - true: baris kosong di dalam SEGMEN DATA tabel (isi baris/sel data)
 *     dipertahankan apa adanya, supaya tinggi tabel (spasi sisa pengisi) hasil
 *     export Stimulsoft killSpaceLines=false tetap terjaga. Segmen tabel LAIN
 *     (header kolom, band Total/summary, kotak tanda tangan) TETAP dirapatkan
 *     seperti default — jadi hanya spasi di dalam isi tabel data yang dibawa.
 *
 * Deteksi segmen (khusus mode preserve): laporan faktur (mis. Hutang) tiap
 * halaman berpola blok teks master -> border -> [segmen HEADER kolom] ->
 * border -> [segmen DATA] -> border -> [segmen Total/summary] ... Segmen DATA
 * = segmen pipe ke-2 sejak blok teks terakhir. Penghitung segmen di-reset tiap
 * kali ketemu baris teks non-tabel (blok master / Terbilang).
 */
function collapseEmptyLines(text, options) {
  const preserveTableBlanks = !!(options && options.preserveTableBlanks);
  const lines = text.split('\n');
  const out = [];

  let pureBlankRun = 0;
  let tableBlankLines = [];
  // Apakah antrean baris kosong tabel saat ini berada di segmen DATA?
  let tableBlankIsData = false;

  // Pelacakan segmen tabel (hanya berpengaruh saat preserveTableBlanks).
  let pipeSegment = 0;
  let inPipeSegment = false;

  const isPureBlank = (line) => /^[ \t\r]*$/.test(line);
  const isTableEmpty = (line) => /^[ \t|\r]*$/.test(line) && line.includes('|');
  const isBorderLine = (line) => /-{4,}/.test(line);
  // Baris teks non-tabel (blok master / Terbilang): tak ada '|' & bukan border.
  const isTextLine = (line) => !line.includes('|') && !isBorderLine(line);

  // Proses antrean baris kosong di dalam tabel (sel '|' + spasi saja).
  const flushTableBlanks = () => {
    if (tableBlankLines.length === 0) return;
    if (preserveTableBlanks && tableBlankIsData) {
      // Segmen DATA: bawa semua spasi apa adanya (jaga tinggi tabel).
      for (const l of tableBlankLines) out.push(l);
    } else if (tableBlankLines.length >= 2) {
      // Segmen non-data / mode default: rentetan >= 2 disisakan 1 baris,
      // rentetan tunggal dibuang agar rapat.
      out.push(tableBlankLines[0]);
    }
    tableBlankLines = [];
  };

  const flushPureBlank = () => {
    if (pureBlankRun >= 3) out.push('');
    pureBlankRun = 0;
  };

  for (const line of lines) {
    if (isPureBlank(line)) {
      // Jika sebelumnya ada antrean baris tabel kosong, proses terlebih dahulu
      flushTableBlanks();
      pureBlankRun++;
    } else if (isTableEmpty(line)) {
      // Jika sebelumnya ada antrean baris murni kosong, proses terlebih dahulu
      flushPureBlank();
      // Baris kosong pertama = mulai segmen pipe baru bila belum di dalamnya.
      if (!inPipeSegment) {
        inPipeSegment = true;
        pipeSegment++;
      }
      if (tableBlankLines.length === 0) tableBlankIsData = pipeSegment === 2;
      tableBlankLines.push(line);
    } else {
      // Baris berisi: teks biasa, border ----, atau baris data tabel.
      flushPureBlank();
      if (isBorderLine(line)) {
        // Border menutup segmen pipe berjalan.
        inPipeSegment = false;
        flushTableBlanks();
      } else if (isTextLine(line)) {
        // Blok teks (master / Terbilang): keluar tabel, reset hitung segmen.
        inPipeSegment = false;
        pipeSegment = 0;
        flushTableBlanks();
      } else {
        // Baris data tabel (punya '|' dan ada isinya).
        if (!inPipeSegment) {
          inPipeSegment = true;
          pipeSegment++;
        }
        flushTableBlanks();
      }
      out.push(line);
    }
  }

  // Pembersihan sisa antrean di akhir teks
  flushPureBlank();
  flushTableBlanks();

  return out.join('\n');
}

/**
 * Kunci tinggi blok tabel (isi tabel & kotak TTD) jadi jumlah baris yang tetap.
 *
 * Kenapa perlu: export Text Stimulsoft membulatkan posisi milimeter tiap
 * komponen ke baris karakter. Begitu satu sel data ter-wrap (mis. coa_text
 * "Kas Fisik - Pusat" jadi 2 baris) band ikut tumbuh melewati tinggi desainnya,
 * hasilnya blok tabel jadi 1 baris lebih tinggi dari halaman lain — Total /
 * Terbilang / TTD ikut turun dan cetakan meleset dari form pra-cetak. Artefak
 * yang sama juga muncul di kotak TTD (kadang 3 baris, kadang 4).
 *
 * `targetRows` = jumlah baris yang dikunci untuk blok tabel ke-1, ke-2, dst.
 * dalam SATU halaman (dipisah Form Feed). Boleh angka tunggal (cuma isi tabel)
 * atau array, mis. [6, 3] = isi tabel 6 baris, kotak TTD 3 baris. Blok yang
 * tidak punya angka target dibiarkan apa adanya.
 *
 * Penyesuaian tingginya cuma lewat baris KOSONG di tepi blok:
 *   - kelebihan baris: buang baris kosong dari atas dulu, baru dari bawah;
 *   - kekurangan baris: tambah baris kosong di bawah.
 * Baris kosong DI ANTARA baris isi tidak pernah disentuh — spasi asli hasil
 * export tetap apa adanya — dan baris isi tidak pernah dipotong (kalau isinya
 * sendiri sudah lebih tinggi dari target, blok dibiarkan).
 */
function normalizeTableBody(text, targetRows) {
  const targets = (Array.isArray(targetRows) ? targetRows : [targetRows]).map(
    (n) => (typeof n === 'number' && n > 0 ? n : 0)
  );
  if (!targets.some((n) => n > 0)) return text;

  const lines = text.split('\n');
  const out = [];

  const isBorderLine = (line) => /-{4,}/.test(line);
  const isTextLine = (line) => !line.includes('|') && !isBorderLine(line);
  const isBlankRow = (line) => /^[ \t|\r]*$/.test(line) && line.includes('|');
  const isPureBlank = (line) => /^[ \t\r]*$/.test(line);
  // Baris kosong cadangan: pertahankan posisi '|' persis seperti baris aslinya.
  const blankRowFrom = (line) => line.replace(/[^|]/g, ' ');

  let pipeSegment = 0;
  let inPipeSegment = false;
  // Blok tabel ke berapa dalam halaman ini (isi tabel = 0, kotak TTD = 1, ...).
  let blockIndex = 0;
  let inBlock = false;
  let buffer = null;
  let bufferTarget = 0;

  const flushBuffer = () => {
    if (!inBlock) return;
    inBlock = false;
    blockIndex++;
    if (!buffer) return;

    const body = buffer;
    const target = bufferTarget;
    buffer = null;

    const filler = body.find(isBlankRow) || blankRowFrom(body[0] || '');

    // Kelebihan: kikis baris kosong dari atas dulu (artefak pembulatan paling
    // sering nyangkut di situ), baru dari bawah. Baris isi tidak pernah hilang.
    while (body.length > target) {
      if (isBlankRow(body[0])) body.shift();
      else if (isBlankRow(body[body.length - 1])) body.pop();
      else break;
    }
    // Kekurangan: tambal di bawah.
    while (body.length < target) body.push(filler);

    for (const l of body) out.push(l);
  };

  for (const line of lines) {
    if (isPureBlank(line)) {
      flushBuffer();
      out.push(line);
    } else if (isBorderLine(line)) {
      flushBuffer();
      inPipeSegment = false;
      out.push(line);
    } else if (isTextLine(line)) {
      // Blok teks (master / Terbilang): keluar tabel, reset hitung segmen.
      flushBuffer();
      inPipeSegment = false;
      pipeSegment = 0;
      out.push(line);
    } else {
      if (!inPipeSegment) {
        inPipeSegment = true;
        pipeSegment++;
      }
      // Segmen pipe ke-2 sejak blok teks terakhir = isi blok tabel (segmen ke-1
      // = baris judul kolomnya).
      const buffered = pipeSegment === 2 && targets[blockIndex] > 0;
      if (pipeSegment === 2) inBlock = true;
      if (buffered) {
        if (!buffer) {
          buffer = [];
          bufferTarget = targets[blockIndex];
        }
        buffer.push(line);
      } else {
        out.push(line);
      }
    }

    // Form Feed = ganti halaman: mulai lagi dari nol.
    if (line.indexOf('\f') !== -1) {
      flushBuffer();
      pipeSegment = 0;
      inPipeSegment = false;
      blockIndex = 0;
    }
  }

  flushBuffer();
  return out.join('\n');
}

/**
 * Penanda baris cadangan sudah selesai tugasnya — ganti dengan spasi selebar
 * aslinya (2 kolom) supaya kolom komponen lain yang kebetulan sebaris tidak
 * bergeser.
 */
function stripKeepers(text) {
  return text.replace(KEEPER_TOKEN, '  ');
}

/**
 * Atribut cetak ESC/P. Tiap "on" selalu dipasangkan dengan "off" di ujung span
 * yang sama, jadi gaya tidak pernah bocor ke kolom/baris berikutnya.
 *
 * Catatan: ESC - (underline) di ESC/P ikut menggarisbawahi SPASI, jadi sengaja
 * hanya dipasang pada isi sel (bukan sepanjang baris) supaya garisnya tidak
 * menyambung melewati pemisah kolom '|'.
 */
const STYLE_CODES = {
  bold: { on: ESC + 'E', off: ESC + 'F' },
  italic: { on: ESC + '4', off: ESC + '5' },
  underline: { on: ESC + '-' + '\x01', off: ESC + '-' + '\x00' }
};

/**
 * Penanda gaya yang ditulis LANGSUNG di dalam template .mrt text-mode.
 *
 * Kenapa perlu: StiTxtExportSettings tidak punya jalur apa pun untuk atribut
 * font — keluarannya teks polos, jadi bold/italic/underline yang diatur di
 * komponen MRT TIDAK ikut ter-export. Satu-satunya cara membawa niat desain
 * dari MRT ke hasil export adalah menitipkannya sebagai teks biasa.
 *
 *   @B -> bold      @I -> italic      @U -> underline
 *
 * Ditulis di isi field, mis. Text komponen = "@B{data.nobukti}" atau
 * "@UNAMA PERKIRAAN". Boleh digabung: "@B@U{data.total}". Huruf besar/kecil
 * bebas, dan letaknya di depan atau di belakang isi sama saja. Hanya dikenali
 * di awal atau sesudah spasi, supaya "a@Bc" di data asli tidak ikut terbaca.
 *
 * Gaya berlaku untuk SATU field tempat penanda itu ditulis — batas field
 * adalah pemisah kolom '|' atau jarak >= 2 spasi. Jadi @B di "{data.judul}"
 * tidak menular ke "No Bukti" yang kebetulan sebaris.
 *
 * KUNCI — kenapa tidak sekadar dihapus: penanda memakan 2 kolom karakter di
 * hasil export, dan Stimulsoft sudah terlanjur menata posisi field memakai
 * lebar itu. Kalau cuma dihapus, semua isi di kanannya bergeser 2 kolom dan
 * border tabel pecah; kalau diganti spasi di tempatnya, teksnya yang bergeser
 * 2 kolom ke kanan. Jadi penanda DIHAPUS, lalu 2 kolom itu DIKEMBALIKAN ke
 * jarak di kiri/kanan field menurut perbandingan jarak yang sudah ada:
 *
 *   rata-kiri  (jarak cuma di kanan) -> semua dikembalikan ke kanan
 *   rata-kanan (jarak cuma di kiri)  -> semua dikembalikan ke kiri
 *   rata-tengah (jarak dua sisi)     -> dibagi dua
 *
 * Hasilnya teks mendarat di kolom yang sama persis seperti kalau penandanya
 * tidak pernah ditulis, sementara lebar sel & posisi '|' tetap utuh.
 *
 * Catatan desain MRT: penanda tetap memakan lebar KOMPONEN Text-nya saat
 * Stimulsoft merender. Kalau komponennya mepet, isinya bisa ter-wrap jadi dua
 * baris — itu terjadi di dalam Stimulsoft dan tidak bisa dibatalkan di sini.
 * Lebarkan komponennya sekitar 2 karakter kalau itu terjadi.
 *
 * `mode`:
 *   'convert' -> penanda dibuang, gaya ESC/P dipasang (cetak ke printer).
 *   'strip'   -> penanda dibuang tanpa kode escape (mode download / cek isi).
 *   false     -> biarkan apa adanya.
 */
const MARKER_STYLES = { b: 'bold', i: 'italic', u: 'underline' };
// @N masih dikenali (dan dibuang) demi template lama; sekarang tidak perlu
// lagi karena gaya otomatis berhenti di ujung field.
const MARKER_RUN = /(?:@[biunBIUN])+/g;
// Jarak antar-field: >= 2 spasi/tab. Satu spasi dianggap bagian dari isi
// ("NAMA PERKIRAAN", "Kas Fisik - Mdn" tetap satu field).
const FIELD_GAP = /([ \t]{2,})/;

function applyMarkersInCell(cell, emitCodes) {
  if (cell.indexOf('@') === -1) return cell;

  // Pecah jadi selang-seling: [isi][jarak][isi][jarak]... Indeks genap = isi.
  const parts = cell.split(FIELD_GAP);
  let touched = false;

  for (let i = 0; i < parts.length; i += 2) {
    if (!parts[i] || parts[i].indexOf('@') === -1) continue;

    const styles = [];
    let removed = 0;
    const stripped = parts[i].replace(MARKER_RUN, (run, offset, str) => {
      // Hanya dianggap penanda kalau menempel di TEPI isi field (depan atau
      // belakang) atau dipisah spasi. Dengan begitu "a@Bukan" dan
      // "admin@Boss" di data asli tidak ikut terbaca sebagai penanda.
      const before = offset === 0 ? '' : str[offset - 1];
      const afterIdx = offset + run.length;
      const after = afterIdx >= str.length ? '' : str[afterIdx];
      const atStart = before === '' || /\s/.test(before);
      const atEnd = after === '' || /\s/.test(after);
      if (!atStart && !atEnd) return run;

      removed += run.length;
      for (let j = 0; j < run.length; j += 2) {
        const style = MARKER_STYLES[run[j + 1].toLowerCase()];
        if (style && styles.indexOf(style) === -1) styles.push(style);
      }
      return '';
    });
    if (removed === 0) continue;
    touched = true;

    // Kembalikan lebar yang tadi dipakai penanda ke jarak kiri/kanan field.
    const hasLead = i - 1 >= 0;
    const hasTrail = i + 1 < parts.length;
    const lead = hasLead ? parts[i - 1].length : 0;
    const trail = hasTrail ? parts[i + 1].length : 0;

    let addLead = 0;
    if (hasLead && !hasTrail) addLead = removed;
    else if (hasLead && hasTrail && lead + trail > 0) {
      addLead = Math.round((removed * lead) / (lead + trail));
    }
    const addTrail = removed - addLead;

    // Kalau field ini tidak punya jarak di sisi yang dituju (sel mepet, mis.
    // "|@IDibukukan|"), spasinya ditempel langsung di tepi isi — di LUAR kode
    // escape supaya tidak ikut tergaris-bawahi. Lebar sel tetap utuh.
    let padLead = '';
    let padTrail = '';
    if (addLead > 0) {
      if (hasLead) parts[i - 1] += ' '.repeat(addLead);
      else padLead = ' '.repeat(addLead);
    }
    if (addTrail > 0) {
      if (hasTrail) parts[i + 1] += ' '.repeat(addTrail);
      else padTrail = ' '.repeat(addTrail);
    }

    if (emitCodes && styles.length > 0) {
      const on = styles.map((s) => STYLE_CODES[s].on).join('');
      const off = styles
        .slice()
        .reverse()
        .map((s) => STYLE_CODES[s].off)
        .join('');
      // Kode dipasang hanya di sekeliling isi, bukan spasi tepi — ESC - ikut
      // menggarisbawahi spasi.
      parts[i] =
        padLead +
        stripped.replace(
          /^(\s*)(\S[\s\S]*\S|\S)(\s*)$/,
          (_m, before, content, after) => before + on + content + off + after
        ) +
        padTrail;
    } else {
      parts[i] = padLead + stripped + padTrail;
    }
  }

  return touched ? parts.join('') : cell;
}

function applyStyleMarkers(text, mode) {
  if (!mode) return text;
  const emitCodes = mode === 'convert';

  return text
    .split('\n')
    .map((line) =>
      line.indexOf('|') !== -1
        ? line
            .split('|')
            .map((cell) => applyMarkersInCell(cell, emitCodes))
            .join('|')
        : applyMarkersInCell(line, emitCodes)
    )
    .join('\n');
}

/**
 * Bersihkan border Stimulsoft (Unicode → ASCII '-'/'|') + rapikan garis pemisah.
 */
function convertReportText(text, options) {
  const linesPerPage = options ? options.linesPerPage : undefined;
  const preserveTableBlanks = options ? options.preserveTableBlanks : undefined;
  const tableBodyRows = options ? options.tableBodyRows : undefined;
  const styleMarkers = options ? options.styleMarkers : undefined;

  let cleaned = moveFormFeedAfterFooter(replaceBorderChars(text));

  cleaned = zipStaggeredLines(cleaned);
  // Selesaikan tinggi blok ber-@K dulu (baris wrap memakan jatah cadangan),
  // baru perapatan baris kosong jalan di atas blok yang tingginya sudah final.
  cleaned = settleKeeperBlocks(cleaned);
  cleaned = collapseEmptyLines(cleaned, { preserveTableBlanks });
  cleaned = normalizeTableBody(cleaned, tableBodyRows);
  // Bold/italic/underline HANYA dari penanda @B/@I/@U di template .mrt —
  // tidak ada gaya yang ditempel otomatis berdasarkan tebakan peran baris.
  // Harus paling akhir: tahap-tahap di atas menganalisis posisi kolom, dan
  // kode escape akan mengacaukan hitungannya.
  cleaned = applyStyleMarkers(cleaned, styleMarkers);
  // Penanda baris cadangan dilepas paling akhir — semua tahap yang menghitung
  // baris di atas butuh dia tetap terlihat sebagai baris berisi.
  cleaned = stripKeepers(cleaned);

  if (!linesPerPage || linesPerPage <= 0) {
    return cleaned;
  }

  return buildPageLengthPreamble(linesPerPage) + cleaned + buildResetSuffix();
}

function parseRect(rectStr) {
  const parts = rectStr.split(',').map(Number);
  return { x: parts[0] ?? 0, w: parts[2] ?? 0 };
}

function getCellValue(textField) {
  if (!textField) return '';
  if (typeof textField === 'string') return textField;
  return typeof textField.Value === 'string' ? textField.Value : '';
}

function extractFieldKey(value, prefix) {
  const m = value.match(/^\{([^}]+)\}$/);
  if (!m) return null;
  const expr = m[1];
  if (expr === 'Line') return '__no__';
  if (expr.startsWith(prefix + '.')) return expr.slice(prefix.length + 1);
  return null;
}

function extractHeaderText(value) {
  if (!value || value.startsWith('{')) return null;
  const trimmed = value.trim();
  if (trimmed.endsWith(':')) return null;
  return trimmed || null;
}

function fitColumnsToData(columns, rows) {
  return columns.map((col) => {
    const headerMin = col.header.length + 1;
    let dataMax = 0;
    if (col.key === '__no__') {
      dataMax = String(rows.length).length + 1;
    } else {
      for (const row of rows) {
        const len = String(row[col.key] ?? '').length;
        if (len > dataMax) dataMax = len;
      }
    }
    return { ...col, width: Math.max(headerMin, dataMax + 1) };
  });
}

async function convertMrtToTextColumns(mrtPath, prefix, pageWidth) {
  prefix = prefix ?? 'data';
  pageWidth = pageWidth ?? 132;
  try {
    const res = await fetch(mrtPath);
    if (!res.ok) {
      console.error(`MRT converter: fetch gagal ${res.status} ${mrtPath}`);
      return [];
    }
    const mrt = await res.json();

    const pages = mrt.Pages || {};
    const page = pages['0'] ?? Object.values(pages)[0];
    if (!page) return [];

    const compList = Object.values(page.Components || {});
    const dataCells = [];
    const headerCells = [];

    for (const comp of compList) {
      if (comp.Ident === 'StiDataBand') {
        const dsName = (comp.DataSourceName || '').toLowerCase();
        const pfx = prefix.toLowerCase();
        const matches = !dsName || dsName === pfx || dsName.endsWith('.' + pfx);
        if (!matches) continue;

        for (const cell of Object.values(comp.Components || {})) {
          if (cell.Ident !== 'StiText' || !cell.ClientRectangle) continue;
          const value = getCellValue(cell.Text);
          if (!value) continue;
          const key = extractFieldKey(value, prefix);
          if (!key) continue;
          const { x, w } = parseRect(cell.ClientRectangle);
          const align =
            cell.HorAlignment === 'Center'
              ? 'center'
              : cell.HorAlignment === 'Right'
              ? 'right'
              : 'left';
          dataCells.push({ key, x, width: w, align });
        }
      }

      if (
        comp.Ident === 'StiHeaderBand' ||
        comp.Ident === 'StiPageHeaderBand'
      ) {
        for (const cell of Object.values(comp.Components || {})) {
          if (cell.Ident !== 'StiText' || !cell.ClientRectangle) continue;
          const value = getCellValue(cell.Text);
          const header = extractHeaderText(value);
          if (!header) continue;
          const { x } = parseRect(cell.ClientRectangle);
          headerCells.push({ text: header, x });
        }
      }
    }

    if (dataCells.length === 0) return [];
    dataCells.sort((a, b) => a.x - b.x);
    const totalMrtWidth = dataCells.reduce((s, c) => s + c.width, 0);
    if (totalMrtWidth === 0) return [];

    return dataCells.map((dc) => {
      const bestHeader = headerCells.reduce((best, h) => {
        if (!best) return h;
        return Math.abs(h.x - dc.x) < Math.abs(best.x - dc.x) ? h : best;
      }, null);

      const charWidth = Math.max(
        Math.round((dc.width / totalMrtWidth) * pageWidth),
        4
      );
      return {
        key: dc.key,
        header: bestHeader?.text ?? dc.key.toUpperCase(),
        width: charWidth,
        align: dc.align
      };
    });
  } catch (err) {
    console.error('MRT converter error:', err);
    return [];
  }
}

module.exports = {
  MRT_CONVERTER_VERSION,
  replaceBorderChars,
  appendEject,
  settleKeeperBlocks,
  collapseEmptyLines,
  normalizeTableBody,
  stripKeepers,
  applyStyleMarkers,
  convertReportText,
  buildPageLengthPreamble,
  buildResetSuffix,
  cpiToZoomX,
  buildCpiPrefix,
  interleaveCpiPages,
  fitColumnsToData,
  convertMrtToTextColumns
};
