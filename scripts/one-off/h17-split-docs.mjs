// One-off H17 migration: split docs/evals.md, docs/handoff.md and the board into one file
// per card. Verifies that no line is lost before writing anything.
//   node scripts/one-off/h17-split-docs.mjs <repo root> [--write] [--from <git ref>]
// With --from, the three old files are read from that ref (H17 ran it --from origin/main).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const root = args[0];
const write = args.includes('--write');
const from = args.includes('--from') ? args[args.indexOf('--from') + 1] : 'HEAD';
const { sectionHeadings } = await import(pathToFileURL(`${root}/scripts/check-structure.mjs`).href);
const read = path => execFileSync('git', ['show', `${from}:${path}`], { cwd: root, maxBuffer: 1e9 }).toString().replace(/\r\n/g, '\n');
const out = new Map();
const put = (path, text) => {
  if (out.has(path)) throw new Error(`written twice: ${path}`);
  out.set(path, text);
};

// --- Board -------------------------------------------------------------------------
const board = read('docs/delivery-board.md');
const boardLines = board.split('\n');
const tableStart = boardLines.findIndex(line => line.startsWith('| Card |'));
const rows = boardLines.filter(line => /^\| /u.test(line) && !/^\| (?:Card|---) /u.test(line) && !line.startsWith('| --- '));
const idOf = row => row.slice(2).split(/\s/u)[0];
const ids = rows.map(idOf);
const byLower = new Map(ids.map(id => [id.toLowerCase(), id]));
if (byLower.size !== ids.length) throw new Error('duplicate card IDs');
// The notes among and under the rows (old merges left eight rows after them) stay, as one
// block below the generated table; every row, wherever it was, becomes a card file.
const boardOutro = boardLines.slice(tableStart).filter(line => !line.startsWith('|')).join('\n').replace(/\n{3,}/gu, '\n\n').replace(/^\n+|\n+$/gu, '');
for (const row of rows) {
  // S1 said "Review", which is not one of the five states.
  const fixed = row.replace(/\| Review \|$/u, '| In review |');
  put(`docs/cards/${idOf(row)}.md`, `${fixed}\n`);
}
const boardIntro = boardLines.slice(0, tableStart).join('\n').replace(/\n+$/u, '');

// --- Sections ----------------------------------------------------------------------
const cycleCard = text => {
  const number = text.match(/\bcycle\s+(\d+[a-z]?)\b/iu)?.[1];
  return number && byLower.get(`c${number}`.toLowerCase());
};
function split(text) {
  const heads = sectionHeadings(text);
  const preamble = text.slice(0, heads[0]?.index ?? text.length);
  const sections = heads.map((head, index) => ({ heading: head.heading, text: text.slice(head.index, heads[index + 1]?.index ?? text.length) }));
  return { preamble, sections };
}
const evalCard = heading => {
  const text = heading.replace(/^##\s+/u, '').replace(/^Card\s+/u, '');
  const token = text.match(/^([A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)/u)?.[1];
  return (token && byLower.get(token.toLowerCase())) || cycleCard(text);
};
const handoffCard = heading => heading.replace(/^##\s+/u, '').split(/[\s:(),—–]+/u).map(token => byLower.get(token.toLowerCase())).find(Boolean) || cycleCard(heading);

// A moved section sits one folder deeper (docs/evals/ instead of docs/), so a relative
// link gains "../" and still points where it did; links in code fences, absolute links and
// anchors are left alone (H17 round 1). The same function is used by the line check.
export const fenceLine = /^ {0,3}(`{3,}|~{3,})/u;
export function moveLinks(text) {
  let fence = null;
  return text.split('\n').map(line => {
    const run = fenceLine.exec(line)?.[1];
    if (fence) {
      if (run && run[0] === fence[0] && run.length >= fence.length && line.trim() === run) fence = null;
      return line;
    }
    if (run) {
      fence = run;
      return line;
    }
    const relative = target => !/^(?:[a-z][a-z0-9+.-]*:|#|\/)/iu.test(target);
    if (/^\s*\[[^\]]+\]:\s+\S/u.test(line)) {
      return line.replace(/^(\s*\[[^\]]+\]:\s+)(\S+)/u, (whole, label, target) => (relative(target) ? `${label}../${target}` : whole));
    }
    // Inline code spans are recorded text, such as a test input: they are kept as they
    // are, and only the text between them is relinked (H17 round 2).
    return line.split(/(`+[^`]*?`+)/u).map((part, index) => (index % 2
      ? part
      : part.replace(/\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/gu, (whole, target, title) => (relative(target) ? `](../${target}${title})` : whole)))).join('');
  }).join('\n');
}

// Two headings an old merge repeated with different text: both copies stay, and the
// second copy's heading says so, so no evals file repeats a heading.
const secondCopy = ' — second copy from an old merge (H17 kept both)';
function markSecondCopies(texts) {
  const seenHeadings = new Set();
  return texts.map(text => {
    const heading = text.split('\n')[0].trimEnd();
    if (!seenHeadings.has(heading)) {
      seenHeadings.add(heading);
      return text;
    }
    return text.replace(/^[^\n]*/u, line => `${line.trimEnd()}${secondCopy}`);
  });
}

const report = {};
for (const [name, cardOf, title] of [['evals', evalCard, '# Evals history'], ['handoff', handoffCard, '# Handoff history']]) {
  const text = read(`docs/${name}.md`);
  const { preamble, sections } = split(text);
  const seen = new Set();
  const groups = new Map();
  let dropped = 0;
  for (const section of sections) {
    // A section repeated word for word (from old bad merges) is kept once.
    const key = section.text.replace(/\n+$/u, '');
    if (seen.has(key)) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    const card = cardOf(section.heading) ?? 'history';
    if (!groups.has(card)) groups.set(card, []);
    groups.get(card).push(section.text.replace(/\n*$/u, '\n'));
  }
  let renamed = 0;
  for (const [card, texts] of groups) {
    const marked = markSecondCopies(texts);
    renamed += marked.filter((text, index) => text !== texts[index]).length;
    const body = moveLinks(marked.join('\n'));
    put(`docs/${name}/${card}.md`, card === 'history' ? `${title}\n\nSections from before H17 that name no card, in their original order.\n\n${body}` : body);
  }
  // Every line of a kept section is in exactly one new file, in its original order.
  const keptLines = [...seen].join('\n').split('\n').filter(line => line.trim()).length;
  const newLines = [...groups.values()].flat().join('\n').split('\n').filter(line => line.trim()).length;
  if (keptLines !== newLines) throw new Error(`${name}: ${keptLines} kept lines but ${newLines} written`);
  report[name] = { sections: sections.length, dropped, files: groups.size, history: groups.get('history')?.length ?? 0, renamed, keptLines };
  out.set(`__preamble_${name}`, preamble.replace(/\n+$/u, ''));
}
report.board = { rows: rows.length };

// A card's handoff that sent readers to "the eval log" meant that card's section, which now
// has its own file, and the other way round; such links point at the card's file. A link
// in a history file, or for a card without its own file, still points at the index
// (H17 round 3).
let retargeted = 0;
for (const [from, to] of [['handoff', 'evals'], ['evals', 'handoff']]) {
  for (const [path, text] of out) {
    const card = path.match(new RegExp(`^docs/${from}/(.+)\\.md$`, 'u'))?.[1];
    if (!card || card === 'history' || !out.has(`docs/${to}/${card}.md`)) continue;
    // Not inside inline code: only links the relinking already rewrote begin with "../".
    const next = text.replace(new RegExp(`\\]\\(\\.\\./${to}\\.md(?:#[^)]*)?\\)`, 'gu'), () => {
      retargeted += 1;
      return `](../${to}/${card}.md)`;
    });
    out.set(path, next);
  }
}
report.retargeted = retargeted;
console.log(JSON.stringify(report, null, 2));

if (write) {
  for (const [path, text] of out) {
    if (path.startsWith('__')) continue;
    mkdirSync(`${root}/${path.split('/').slice(0, -1).join('/')}`, { recursive: true });
    writeFileSync(`${root}/${path}`, text);
  }
  const marker = (name, body) => `<!-- BEGIN GENERATED: ${name} (node scripts/docs-index.mjs; do not edit by hand) -->\n${body}\n<!-- END GENERATED: ${name} -->\n`;
  writeFileSync(`${root}/docs/delivery-board.md`, `${boardIntro}\n\nEach card is one file in \`docs/cards/<ID>.md\` holding its table row. Edit that file, then run \`node scripts/docs-index.mjs\` to rebuild the table below.\n\n${marker('board', '')}\n${boardOutro}\n`);
  writeFileSync(`${root}/docs/evals.md`, `${out.get('__preamble_evals')}\n\nSince H17 each card's acceptance eval and review rounds are in \`docs/evals/<ID>.md\`; \`docs/evals/history.md\` holds the sections from before H17 that name no card.\n\n${marker('evals', '')}`);
  writeFileSync(`${root}/docs/handoff.md`, `${out.get('__preamble_handoff')}\n\nSince H17 each card's checkpoints are in \`docs/handoff/<ID>.md\` (new ones go at the top; a few old files keep their original order); \`docs/handoff/history.md\` holds the checkpoints from before H17 that name no card. The list below is each card's newest dated checkpoint, newest first.\n\n${marker('handoff', '')}`);
}
