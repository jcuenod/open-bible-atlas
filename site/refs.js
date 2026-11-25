/* Forgiving Bible reference parsing for Open Bible Atlas.
 *
 * AtlasRefs.create(books, verses) returns a parser over the atlas's own book list:
 *   suggest(text, { context, limit })  ranked interpretations of what was typed
 *   parse(text, { context })           the best interpretation, or null
 *   long(q) / short(q)                 "1 Samuel 17:1–11" / "1 Sam 17:1–11"
 *
 * A reference is one contiguous range { b, c1, v1, c2, v2 }; v1 and v2 are both null when the
 * range is whole chapters. Lists ("Acts 13:1–3, 14:26–28") widen to the range that covers them.
 */
(() => {
"use strict";

// id, name, extra abbreviations. Numbered books share a row: "1Sam" and "2Sam" both use "Sam".
const NAMES = {
  Gen: ["Genesis", "gn ge"], Exod: ["Exodus", "ex exo"], Lev: ["Leviticus", "lv le"],
  Num: ["Numbers", "nm nu nb"], Deut: ["Deuteronomy", "dt de"], Josh: ["Joshua", "jos jsh"],
  Judg: ["Judges", "jdg jg jdgs"], Ruth: ["Ruth", "ru rth rt"], Sam: ["Samuel", "sm sa s"],
  Kgs: ["Kings", "ki kg kgs k kin"], Chr: ["Chronicles", "ch chron chr"], Ezra: ["Ezra", "ezr"],
  Neh: ["Nehemiah", "ne"], Esth: ["Esther", "est es"], Job: ["Job", "jb"],
  Ps: ["Psalms", "psalm psa pss psm pslm"], Prov: ["Proverbs", "pr prv pro"],
  Eccl: ["Ecclesiastes", "ecc ec qoh qoheleth"],
  Song: ["Song of Songs", "songs sos sg sng songofsolomon canticles cant canticleofcanticles"],
  Isa: ["Isaiah", "is"], Jer: ["Jeremiah", "je jr"], Lam: ["Lamentations", "la"],
  Ezek: ["Ezekiel", "eze ezk"], Dan: ["Daniel", "dn da"], Hos: ["Hosea", "ho"], Joel: ["Joel", "jl joe"],
  Amos: ["Amos", "am"], Obad: ["Obadiah", "ob"], Jonah: ["Jonah", "jon jnh"], Mic: ["Micah", "mc mi"],
  Nah: ["Nahum", "na"], Hab: ["Habakkuk", "hb"], Zeph: ["Zephaniah", "zep zp"], Hag: ["Haggai", "hg"],
  Zech: ["Zechariah", "zec zc"], Mal: ["Malachi", "ml"], Matt: ["Matthew", "mt"],
  Mark: ["Mark", "mk mrk mr"], Luke: ["Luke", "lk luk"], John: ["John", "jn jhn joh j"],
  Acts: ["Acts", "ac act actsoftheapostles"], Rom: ["Romans", "ro rm"], Cor: ["Corinthians", "co"],
  Gal: ["Galatians", "ga"], Eph: ["Ephesians", "ephes"], Phil: ["Philippians", "php pp"],
  Col: ["Colossians", ""], Thess: ["Thessalonians", "th thes ths"], Tim: ["Timothy", "ti tm"],
  Titus: ["Titus", "tit ti"], Phlm: ["Philemon", "phm philem pm"], Heb: ["Hebrews", ""],
  Jas: ["James", "jm jms"], Pet: ["Peter", "pe pt p"], Jude: ["Jude", "jud jd"],
  Rev: ["Revelation", "re rv revelations apocalypse apoc"],
};
const ORDINALS = { 1: 1, 2: 2, 3: 3, 4: 4, i: 1, ii: 2, iii: 3, "1st": 1, "2nd": 2, "3rd": 3, first: 1, second: 2, third: 3 };
const NOISE = /\b(?:the|book|books|gospel|epistle|letter|of|to|according|saint|st)\b/g;
const letters = s => s.toLowerCase().replace(/[^a-z]/g, "");

// Edit distance with adjacent transpositions, for typos like "Phillipians" and "Genisis".
function distance(a, b) {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2][j - 2] + 1);
      rows[i][j] = d;
    }
  }
  return rows[a.length][b.length];
}

function create(books, verses) {
  const BK = books.map((b, index) => {
    const num = /^\d/.test(b.id) ? +b.id[0] : 0, base = num ? b.id.slice(1) : b.id;
    const [word, extra] = NAMES[base] ?? [b.sbl.replace(/^\d\s*/, ""), ""];
    const full = letters(word);
    const keys = new Set([full, letters(base), letters(b.sbl), ...extra.split(" ").filter(Boolean)]);
    return { id: b.id, sbl: b.sbl, index, num, full, keys: [...keys], name: (num ? num + " " : "") + word, chapters: verses[b.id] };
  });
  const byId = Object.fromEntries(BK.map(b => [b.id, b]));

  // Tiers: 0 exact name or abbreviation, 1 start of the name, 2 start of an abbreviation, 3 near miss.
  // A book number the reader left off ("John 3" for 1 John) ranks after every unnumbered match.
  function matchBooks(num, word) {
    if (!word) return [];
    const found = [];
    for (const b of BK) {
      if (num && b.num !== num) continue;
      let tier = b.keys.includes(word) ? 0 : b.full.startsWith(word) ? 1 : b.keys.some(k => k.startsWith(word)) ? 2 : -1;
      if (tier < 0 && word.length >= 4) {
        const allowed = word.length >= 6 ? 2 : 1;
        const whole = distance(word, b.full), partial = distance(word, b.full.slice(0, word.length));
        if (whole <= allowed || partial <= 1) tier = 3 + Math.min(whole, partial + 1) / 10;
      }
      if (tier < 0) continue;
      found.push({ book: b, rank: tier + (!num && b.num ? 4 : 0) });
    }
    found.sort((x, y) => x.rank - y.rank || x.book.index - y.book.index);
    return found.some(f => f.rank < 3) ? found.filter(f => f.rank < 3 || f.rank >= 4 && f.rank < 7) : found;
  }

  // "17", "17:4", "17.4-11", "13 - 14", "13:1–14:28", "3 16", "3v16", "1:1ff", "13, 14" ...
  function parseTail(tail, book) {
    const n = book.chapters.length, last = c => book.chapters[c - 1];
    let t = tail.toLowerCase()
      .replace(/[‐-―−]/g, "-")
      .replace(/\b(?:through|thru|to|until)\b/g, "-")
      .replace(/\b(?:and)\b|[&+]/g, ",")
      .replace(/\b(?:chapters?|chaps?|chs?)\b\.?/g, " ")
      .replace(/(\d)\s*(?:verses?|vss?|vv?)\.?\s*(?=\d)/g, "$1:")
      .trim();
    let follow = "";
    t = t.replace(/(\d)\s*(ff?)\.?$/, (_, d, f) => { follow = f; return d; });
    t = t.replace(/(\d)[a-d]\b/g, "$1")
      .replace(/(\d)\.(?=\d)/g, "$1:")
      .replace(/\s*([-:,;])\s*/g, "$1")
      .replace(/[-:,;.\s]+$/, "");
    if (!t.includes(":")) t = t.replace(/(\d)\s+(?=\d)/, "$1:");
    if (!t) return { c1: 1, v1: null, c2: n, v2: null };
    if (/[^0-9:,;\-]/.test(t)) return null;

    let start = null, end = null, chapter = null, inVerses = false, sep = "";
    for (const piece of t.split(/([,;])/)) {
      if (piece === "," || piece === ";") { sep = piece; continue; }
      const m = piece.match(/^(\d{1,3})(?::(\d{1,3}))?(?:-(\d{1,3})(?::(\d{1,3}))?)?$/);
      if (!m) return null;
      const [a, b, c, d] = m.slice(1).map(x => x === undefined ? null : +x);
      let from, to;
      if (b !== null) from = [a, b];
      else if (n === 1 && t !== "1") from = [1, a];                    // Jude 5 is a verse
      else if (inVerses && sep === ",") from = [chapter, a];           // 3:16, 18
      else from = [a, null];
      if (c === null) to = [...from];
      else if (d !== null) to = [c, d];
      else if (from[1] !== null) to = [from[0], c];                    // 3:16-18
      else to = [c, null];                                             // 13-14
      start ??= from;
      end = to; chapter = to[0]; inVerses = to[1] !== null;
    }

    const clamped = start[0] < 1 || start[0] > n;
    const clampC = c => Math.min(Math.max(c, 1), n);
    if (end[0] < start[0] || (end[0] === start[0] && end[1] !== null && end[1] < (start[1] ?? 1))) [start, end] = [end, start];
    let [c1, v1] = start, [c2, v2] = end;
    c1 = clampC(c1); c2 = clampC(c2);
    if (follow === "ff") { if (v2 === null) c2 = n; else v2 = last(c2); }
    if (follow === "f") { if (v2 === null) c2 = clampC(c2 + 1); else v2 += 1; }
    // Make both ends explicit, order them, then drop verses that only restate whole chapters.
    const lo = [c1, Math.min(Math.max(v1 ?? 1, 1), last(c1))], hi = [c2, Math.min(Math.max(v2 ?? last(c2), 1), last(c2))];
    const whole = lo[1] === 1 && hi[1] === last(hi[0]);
    return { c1: lo[0], v1: whole ? null : lo[1], c2: hi[0], v2: whole ? null : hi[1], clamped };
  }

  function split(text) {
    const s = text.trim().replace(/\s+/g, " ");
    const m = s.match(/^(?:(\d|i{1,3}(?=\s)|1st|2nd|3rd|first|second|third)\s*)?([a-z][a-z .'’-]*?)[\s.,:]*(\d.*)?$/i);
    if (!m) return null;
    let name = m[2];
    if (m[3]) name = name.replace(/\s+(?:chapters?|chaps?|chs?)\.?$/i, "") || name;
    return { num: m[1] ? ORDINALS[m[1].toLowerCase()] : 0, name, tail: m[3] ?? "" };
  }

  function isWholeBook(q) {
    return q.v1 === null && q.c1 === 1 && q.c2 === byId[q.b].chapters.length;
  }

  function format(q, name) {
    const pt = (c, v) => v === null ? `${c}` : `${c}:${v}`;
    if (isWholeBook(q)) return name;
    if (q.c1 === q.c2) return `${name} ${pt(q.c1, q.v1)}${q.v2 !== q.v1 ? "–" + q.v2 : ""}`;
    return `${name} ${pt(q.c1, q.v1)}–${pt(q.c2, q.v2)}`;
  }
  const long = q => format(q, byId[q.b].name), short = q => format(q, byId[q.b].sbl);

  function suggest(text, { context = null, limit = 6 } = {}) {
    let candidates, tail;
    if (/^\s*\d/.test(text) && !/[a-z]{2}/i.test(text.replace(/\b(?:ff?|vv?|to|and)\b/gi, "")) && !/^\s*\d\s*[a-z]/i.test(text)) {
      if (!context || !byId[context]) return [];           // "18" or "17:4" continues the current book
      candidates = [{ book: byId[context], rank: 0 }]; tail = text;
    } else {
      const parts = split(text);
      if (!parts) return [];
      candidates = matchBooks(parts.num, letters(parts.name));
      if (!candidates.some(c => c.rank < 3)) {
        const plain = matchBooks(parts.num, letters(parts.name.toLowerCase().replace(NOISE, " ")));
        if (plain.length && (!candidates.length || plain[0].rank < candidates[0].rank)) candidates = plain;
      }
      tail = parts.tail;
    }
    const out = [], seen = new Set();
    for (const { book, rank } of candidates) {
      const range = parseTail(tail, book);
      if (!range) continue;
      const { clamped, ...r } = range, q = { b: book.id, ...r };
      const label = long(q);
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({ q, label, rank: rank + (clamped ? 10 : 0), near: rank % 4 >= 3, clamped, chapters: book.chapters.length, whole: isWholeBook(q) });
    }
    out.sort((a, b) => a.rank - b.rank);
    // A chapter that doesn't exist is only worth offering when nothing else fits.
    return (out.some(s => !s.clamped) ? out.filter(s => !s.clamped) : out).slice(0, limit);
  }

  const parse = (text, options) => suggest(text, { ...options, limit: 1 })[0]?.q ?? null;
  return { suggest, parse, long, short, isWholeBook, book: id => byId[id], books: BK };
}

globalThis.AtlasRefs = { create };
})();
