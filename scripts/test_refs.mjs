// Checks for site/refs.js. Run: node scripts/test_refs.mjs
globalThis.window = globalThis;
await import("../site/data.js");
await import("../site/refs.js");

const R = AtlasRefs.create(ATLAS.books, ATLAS.verses);
const cases = [
  // typed, expected (long form), [book in view]
  ["1 Sam 17", "1 Samuel 17"],
  ["1sam17", "1 Samuel 17"],
  ["1 samuel 17", "1 Samuel 17"],
  ["I Samuel 17", "1 Samuel 17"],
  ["first samuel 17", "1 Samuel 17"],
  ["1st Sam. 17", "1 Samuel 17"],
  ["1 SAM 17:4", "1 Samuel 17:4"],
  ["1 sam 17.4-11", "1 Samuel 17:4–11"],
  ["1 Sam 17:4—11", "1 Samuel 17:4–11"],
  ["1 sam 17 v 4", "1 Samuel 17:4"],
  ["1 sam 17v4", "1 Samuel 17:4"],
  ["1 sam 17 verses 4 to 11", "1 Samuel 17:4–11"],
  ["john 3 16", "John 3:16"],
  ["jn3:16", "John 3:16"],
  ["John 3:16a", "John 3:16"],
  ["john 3:16ff", "John 3:16–36"],
  ["john 3:16f", "John 3:16–17"],
  ["Acts 13-14", "Acts 13–14"],
  ["Acts 13–14", "Acts 13–14"],
  ["acts 13 - 14", "Acts 13–14"],
  ["acts 13 to 14", "Acts 13–14"],
  ["Acts 13, 14", "Acts 13–14"],
  ["Acts 13 and 14", "Acts 13–14"],
  ["Acts 13:1-14:28", "Acts 13–14"],
  ["Acts 13:1-52", "Acts 13"],
  ["Acts 13:1-3, 14:26-28", "Acts 13–14"],
  ["Acts 13:2-3, 14:26-27", "Acts 13:2–14:27"],
  ["acts 13:5-2", "Acts 13:2–5"],
  ["Acts 13:2, 4", "Acts 13:2–4"],
  ["acts 14-13", "Acts 13–14"],
  ["Acts 13:", "Acts 13"],
  ["Acts 13-", "Acts 13"],
  ["Genesis chapter 12", "Genesis 12"],
  ["genesis chapter 12 verse 1", "Genesis 12:1"],
  ["gen ch. 12", "Genesis 12"],
  ["Gen 1-2:3", "Genesis 1:1–2:3"],
  ["gen", "Genesis"],
  ["Genesis", "Genesis"],
  ["Gen 1-50", "Genesis"],
  ["ruth", "Ruth"],
  ["Genisis 12", "Genesis 12"],
  ["Phillipians 4", "Philippians 4"],
  ["Revelations 2", "Revelation 2"],
  ["apocalypse 2", "Revelation 2"],
  ["psalm 23", "Psalms 23"],
  ["Ps. 23", "Psalms 23"],
  ["psa 23", "Psalms 23"],
  ["song of solomon 2", "Song of Songs 2"],
  ["song 2", "Song of Songs 2"],
  ["canticles 2", "Song of Songs 2"],
  ["phil 2", "Philippians 2"],
  ["phm", "Philemon"],
  ["Philemon 5", "Philemon 1:5"],
  ["jude 5-7", "Jude 1:5–7"],
  ["Jude 1", "Jude"],
  ["jude 1:3", "Jude 1:3"],
  ["obadiah", "Obadiah"],
  ["2 john 4", "2 John 1:4"],
  ["II Kings 18–19", "2 Kings 18–19"],
  ["2kgs 18", "2 Kings 18"],
  ["2 ki 18", "2 Kings 18"],
  ["1 chron 11", "1 Chronicles 11"],
  ["1 ch 11", "1 Chronicles 11"],
  ["1 cor 16", "1 Corinthians 16"],
  ["1 thess 1", "1 Thessalonians 1"],
  ["mt 2", "Matthew 2"],
  ["mk 1", "Mark 1"],
  ["lk 24", "Luke 24"],
  ["the gospel of luke 24", "Luke 24"],
  ["Book of Ruth 1", "Ruth 1"],
  ["dt 34", "Deuteronomy 34"],
  ["josh 10", "Joshua 10"],
  ["jdg 4", "Judges 4"],
  ["judges 4", "Judges 4"],
  ["is 37", "Isaiah 37"],
  ["isa 37", "Isaiah 37"],
  ["ezek 27", "Ezekiel 27"],
  ["john 3", "John 3"],
  ["1 john 3", "1 John 3"],
  ["Gen 99", "Genesis 50"],
  ["18", "1 Samuel 18", "1Sam"],
  ["17:4", "1 Samuel 17:4", "1Sam"],
  ["18-19", "1 Samuel 18–19", "1Sam"],
  ["18", null],
  ["xyzzy", null],
  ["", null],
  ["bethlehem", null],
];

let failed = 0;
for (const [typed, want, context] of cases) {
  const q = R.parse(typed, { context });
  const got = q && R.long(q);
  if (got !== want) { failed++; console.log(`FAIL  ${JSON.stringify(typed)} → ${got}   (wanted ${want})`); }
  // Both display forms must read back as the same range.
  for (const form of q ? [R.long(q), R.short(q)] : []) {
    const again = R.parse(form);
    if (!again || R.long(again) !== got) { failed++; console.log(`FAIL  round trip ${form} → ${again && R.long(again)}`); }
  }
}

const labels = text => R.suggest(text).map(s => s.label);
const lists = [
  ["sam", ["1 Samuel", "2 Samuel"]],
  ["kings 2", ["1 Kings 2", "2 Kings 2"]],
  ["john 3", ["John 3", "1 John 3", "2 John 1:3", "3 John 1:3"]],
  ["ph", ["Philippians", "Philemon"]],
  ["ma 3", ["Malachi 3", "Matthew 3", "Mark 3"]],
  ["jude 3", ["Jude 1:3"]],
];
for (const [typed, want] of lists) {
  const got = labels(typed);
  if (JSON.stringify(got) !== JSON.stringify(want)) { failed++; console.log(`FAIL  suggest ${JSON.stringify(typed)} → ${JSON.stringify(got)}   (wanted ${JSON.stringify(want)})`); }
}

console.log(failed ? `${failed} failed` : `ok: ${cases.length + lists.length} reference checks`);
process.exit(failed ? 1 : 0);
