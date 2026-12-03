#!/usr/bin/env node
// Card H23: checks for the Markdown docs. Standard library only. Run from the repository root.
//
//   node scripts/doc-links.mjs                 every relative link in a tracked Markdown file names
//                                              a tracked file (exact case), each #fragment names an
//                                              anchor of that file (GitHub's rules), the README and
//                                              docs/user/ link no stub, and docs/README.md links
//                                              every page under docs/ that is not a stub.
//   node scripts/doc-links.mjs --readme-from REF
//                                              also: every non-blank line taken out of README.md
//                                              since REF is a whole line under docs/user/ or in
//                                              docs/README.md (link targets ignored).
//   node scripts/doc-links.mjs --self-test     the unit cases at the end of this file.
//
// Web links are not fetched. Exit status 1 on any finding. A stub is a page whose title is
// followed by "This page moved to [...]" and at most a list of its sections (see isStub).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { terminalLine } from '../src/text.mjs';

/** GitHub's heading anchor: the rendered text, lowercased, without punctuation but - and _, spaces to hyphens. */
export function slug(heading) {
  return heading
    .replace(/<[^>]*>/gu, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/`/gu, '')
    .replace(/\*+/gu, '')
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/gu, '-');
}

/**
 * The text line by line with HTML comments and code blocks (fenced, also inside block
 * quotes, and indented) blanked. `code: false` also blanks inline code spans.
 */
export function prose(text, { code = false } = {}) {
  const lines = text.replace(/<!--[\s\S]*?-->/gu, match => match.replace(/[^\n]/gu, ' ')).split('\n');
  let fence = null;
  let previousBlank = true;
  let context = 'none'; // 'indented' inside an indented code block, 'list' inside a list item
  return lines.map(line => {
    const body = line.replace(/^(?:\s{0,3}>\s?)+/u, '');
    const open = body.match(/^\s{0,3}(`{3,})([^`]*)$/u) ?? body.match(/^\s{0,3}(~{3,})(.*)$/u);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !open[2].trim()) fence = null;
      return '';
    }
    if (open) { fence = open[1]; previousBlank = false; context = 'none'; return ''; }
    const blank = !line.trim();
    if (!blank && /^(?: {4}|\t)/u.test(line) && (context === 'indented' || (previousBlank && context !== 'list'))) {
      context = 'indented'; previousBlank = false; return '';
    }
    if (!blank) context = /^\s*(?:[-*+]|\d+[.)])\s/u.test(line) || (context === 'list' && /^\s/u.test(line)) ? 'list' : 'none';
    previousBlank = blank;
    return code ? line : line.replace(/(`+)(?:(?!\1).)+?\1/gu, '');
  });
}

/** The anchors a Markdown file offers: its ATX and setext headings, as GitHub numbers repeats, and explicit ids. */
export function anchors(text) {
  const used = new Set();
  const add = heading => {
    const base = slug(heading);
    let candidate = base;
    for (let count = 1; used.has(candidate); count += 1) candidate = `${base}-${count}`;
    used.add(candidate);
  };
  const lines = prose(text, { code: true });
  const ids = [];
  lines.forEach((line, index) => {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/u);
    if (heading) add(heading[1]);
    else if (index + 1 < lines.length && line.trim() && /^\s{0,3}(?:=+|-+)\s*$/u.test(lines[index + 1]) && !/^\s{0,3}(?:[-*+]\s|\d+[.)]\s|>|\|)/u.test(line)) add(line.trim());
    for (const id of line.matchAll(/<a\s+(?:name|id)="([^"]+)"/gu)) ids.push(id[1]);
  });
  for (const id of ids) used.add(id);
  return used;
}

/** A link destination: <with spaces>, or up to two levels of balanced parentheses, then an optional "title". */
const destination = /\]\(\s*(?:<([^>\n]*)>|((?:[^()\s]|\((?:[^()\s]|\([^()\s]*\))*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu;

/** The relative links of one Markdown file, with their line numbers and kind (inline, html or reference). */
export function links(text) {
  const out = [];
  prose(text).forEach((line, index) => {
    for (const match of line.matchAll(destination)) out.push({ line: index + 1, target: match[1] ?? match[2], kind: 'inline' });
    for (const match of line.matchAll(/<a\s[^>]*href="([^"]+)"/gu)) out.push({ line: index + 1, target: match[1], kind: 'html' });
    const reference = line.match(/^\s{0,3}\[(?!\^)[^\]]+\]:\s*(?:<([^>\n]*)>|(\S+))/u);
    if (reference) out.push({ line: index + 1, target: reference[1] ?? reference[2], kind: 'reference' });
  });
  return out.filter(({ target }) => target && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target));
}

/** True for a page that only says it moved: a title, "This page moved to [...]", then at most a list of its sections. */
export function isStub(text) {
  const paragraphs = text.replace(/\r\n/gu, '\n').trim().split(/\n\s*\n/u);
  return paragraphs.length <= 4 && /^#\s/u.test(paragraphs[0]) && /^This page moved to \[/u.test(paragraphs[1] ?? '')
    && paragraphs.slice(2).every(paragraph => /^Its sections\b[^\n]*$/u.test(paragraph)
      || paragraph.split('\n').every(line => /^- <a id="[^"]+"><\/a>\[[^\]]*\]\([^)]*\)$/u.test(line)));
}

const decode = value => { try { return decodeURIComponent(value); } catch { return value; } };

/** A link target as a repository path and a fragment; null when it leaves the repository. */
export function resolve(file, target) {
  const hash = target.indexOf('#');
  const fragment = hash < 0 ? '' : decode(target.slice(hash + 1));
  const path = decode((hash < 0 ? target : target.slice(0, hash)).replace(/\?.*$/u, ''));
  const resolved = !path ? file : path.startsWith('/') ? posix.normalize(path.slice(1)) : posix.normalize(posix.join(posix.dirname(file), path));
  if (resolved.startsWith('..')) return null;
  return { path: resolved.replace(/\/$/u, ''), fragment };
}

// Links that are broken on purpose, each with its reason.
const allowed = new Map([
  ['AGENTS.md docs/strategy/', 'AGENTS.md section 1 names docs/strategy/ "when they exist on your base branch"'],
]);

/** Files that must not link a stub: the readers' entry points. */
const linksNoStub = file => file === 'README.md' || file === 'docs/README.md' || file.startsWith('docs/user/');

/**
 * Broken links among `files` (repository paths), given `read(path)` and the set of tracked paths.
 * Existence is checked against the tracked set, so case and untracked files count as on GitHub.
 */
export function check(files, read, tracked) {
  const cache = new Map();
  const textOf = path => {
    if (!cache.has(path)) cache.set(path, read(path).replace(/\r\n/gu, '\n'));
    return cache.get(path);
  };
  const isFolder = path => [...tracked].some(each => each.startsWith(`${path}/`));
  const broken = [];
  for (const file of files) {
    for (const { line, target } of links(textOf(file))) {
      if (allowed.has(`${file} ${target}`)) continue;
      const report = reason => broken.push({ file, line, target, reason });
      const where = resolve(file, target);
      if (!where) { report('outside the repository'); continue; }
      if (!tracked.has(where.path) && !isFolder(where.path)) { report('no tracked file of that name (case counts)'); continue; }
      if (!tracked.has(where.path) || !/\.md$/iu.test(where.path)) continue;
      if (where.fragment && !anchors(textOf(where.path)).has(where.fragment)) { report('no such heading or anchor'); continue; }
      if (where.path !== file && linksNoStub(file) && isStub(textOf(where.path))) report('links a stub; link the page it moved to');
    }
  }
  return broken;
}

// Card H17: the per-card files are reached through the board, docs/evals.md and
// docs/handoff.md, which scripts/docs-index.mjs builds and checks, so the map does not list them.
const perCard = /^docs\/(?:cards|evals|handoff)\//u;

/** Pages under docs/ (Markdown, not stubs, not the map, not per-card files) that docs/README.md does not link inline. */
export function unmapped(tracked, read) {
  const map = 'docs/README.md';
  if (!tracked.has(map)) return [];
  const linked = new Set(links(read(map).replace(/\r\n/gu, '\n'))
    .filter(({ kind }) => kind !== 'reference')
    .map(({ target }) => resolve(map, target)?.path));
  return [...tracked].filter(path => /^docs\/.*\.md$/u.test(path) && path !== map && !perCard.test(path) && !linked.has(path) && !isStub(read(path))).sort();
}

const fingerprint = line => createHash('sha256').update(line).digest('hex').slice(0, 16);

// Lines card H23 reworded on purpose when it took them out of README.md: the fingerprint of
// the line as `lostLines` compares it (link targets emptied), with the reason.
const reworded = new Map([
  ['ab8db2495c605c8e', 'Install: "The rest of this README works from a checkout" now points to docs/user/how-to/run-from-source.md'],
  ['a6167cb3efc4562c', 'swarm-demo.md "In short": its "See docs/swarm-demo.md" would point at itself'],
  ['2b8c877925dd0426', 'share-a-graph.md "In short": its "See parcels" would point at itself'],
  ['de327224258f9108', 'two-agent-demo.md "In short": "docs/demo.md is the run sheet" became "This page is the run sheet"'],
]);

/**
 * Non-blank lines of `before` that are gone from `after` and are not a whole line of any page
 * in `pool` (link targets ignored). Headings are left out: a moved section gets a page title.
 */
export function lostLines(before, after, pool, skip = new Set(reworded.keys())) {
  const strip = text => text.replace(/\r\n/gu, '\n').replace(/\]\([^)]*\)/gu, ']()');
  const kept = new Set(strip(after).split('\n'));
  const elsewhere = new Set(pool.flatMap(text => strip(text).split('\n')));
  return strip(before).split('\n').filter(line => line.trim() && !/^#{1,6}\s/u.test(line) && !skip.has(fingerprint(line))
    && !kept.has(line) && !elsewhere.has(line));
}

function selfTest() {
  let cases = 0;
  const same = (actual, expected, label) => {
    cases += 1;
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`self-test failed: ${label}: ${JSON.stringify(actual)}`);
  };
  same(slug('Ask about files (M2a, warm)'), 'ask-about-files-m2a-warm', 'punctuation');
  same(slug('*Foo* _bar_ snake_case'), 'foo-bar-snake_case', 'emphasis');
  same(slug('<b>bold</b> [link](x.md) `code`'), 'bold-link-code', 'html, link, code');
  same([...anchors('# A\n## A-1\n## A\nSetext\n===\n# Run `npm ci`\n<a name="Mixed"></a>\n')], ['a', 'a-1', 'a-2', 'setext', 'run-npm-ci', 'Mixed'], 'repeats, setext, inline code, ids');
  same(links([
    '[a](b.md) `[c](d.md)` [e](<f g.md>) [h](a(b).md) [n](a(b(c)).md) [m](mailto:x) [w](//host/x)',
    '[ref]: r.md', '[sp]: <s p.md>', '[^1]: footnote words', '<!-- [z](z.md) -->', '',
    '    [i](indented.md)', '```', '[j](fenced.md)', '```', '> ```', '> [q](quoted.md)', '> ```',
    '```inline``` [after](after.md)', '- item', '', '    [k](list.md)', '',
  ].join('\n')).map(l => `${l.kind}:${l.target}`),
  ['inline:b.md', 'inline:f g.md', 'inline:a(b).md', 'inline:a(b(c)).md', 'reference:r.md', 'reference:s p.md', 'inline:after.md', 'inline:list.md'], 'link forms');
  same(isStub('# X (moved)\n\nThis page moved to [y](y.md).\n'), true, 'stub');
  same(isStub('# X (moved)\n\nThis page moved to [y](y.md).\n\nIts sections:\n\n- <a id="s"></a>[S](y.md#s)\n'), true, 'stub with sections');
  same(isStub('# X\n\nIntro.\n\nMore.\n\nThis page moved to [y](y.md)\n'), false, 'not a stub');
  same(isStub('# X\n\nThis page moved to [y](y.md).\n\nBut it also says more.\n'), false, 'stub with prose is a page');
  const files = {
    'a.md': '[ok](b.md#title) [bad](b.md#nope) [case](B.md) [gone](c.md) [enc](b.md#t%C3%ADtle-two) [root](/b.md) [dir](sub/) [q](b.md?raw=1) [upper](b.md#TITLE) [id](b.md#Mixed)',
    'b.md': '# Title\n## Títle two\n<a name="Mixed"></a>\n', 'sub/x.md': '', 'docs/user/p.md': '[s](../s.md)',
    'docs/s.md': '# S (moved)\n\nThis page moved to [p](user/p.md).\n',
  };
  same(check(['a.md', 'docs/user/p.md'], path => files[path], new Set(Object.keys(files))).map(b => `${b.target} ${b.reason}`), [
    'b.md#nope no such heading or anchor', 'B.md no tracked file of that name (case counts)', 'c.md no tracked file of that name (case counts)',
    'b.md#TITLE no such heading or anchor', '../s.md links a stub; link the page it moved to'], 'check');
  const docs = { 'docs/README.md': '[a](a.md) [c](/docs/c.md)\n[unused]: b.md\n', 'docs/a.md': '', 'docs/b.md': 'text', 'docs/c.md': 'text', 'docs/s.md': files['docs/s.md'],
    'docs/cards/A1.md': '| A1 x |', 'docs/evals/A1.md': 'text', 'docs/handoff/A1.md': 'text', 'docs/cardsx.md': 'text' };
  same(unmapped(new Set(Object.keys(docs)), path => docs[path]), ['docs/b.md', 'docs/cardsx.md'], 'unmapped, per-card files left out');
  same(lostLines('keep\n## Old heading\nmoved [x](a.md)\ngone\nKeep this.\nreworded here\n', 'keep\n',
    ['moved [x](../a.md)', 'Do not Keep this.'], new Set([fingerprint('reworded here')])), ['gone', 'Keep this.'], 'lost lines');
  process.stdout.write(`doc-links self-test: ${cases} cases pass\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
    const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
    const read = path => readFileSync(path, 'utf8');
    const files = [...tracked].filter(path => /\.md$/iu.test(path)).sort();
    const findings = check(files, read, tracked).map(b => `${b.file}:${b.line}: ${JSON.stringify(b.target)} ${b.reason}`);
    for (const path of unmapped(tracked, read)) findings.push(`docs/README.md: does not link ${path}`);
    if (process.argv.includes('--readme-from')) {
      const from = process.argv[process.argv.indexOf('--readme-from') + 1];
      const pool = [...tracked].filter(path => path === 'docs/README.md' || (path.startsWith('docs/user/') && path.endsWith('.md'))).map(read);
      for (const line of lostLines(git('show', `${from}:README.md`), read('README.md'), pool)) {
        findings.push(`README.md line taken out and found nowhere else (fingerprint ${fingerprint(line)}): ${JSON.stringify(line.slice(0, 120))}`);
      }
    }
    // Paths and text come from the repository: escape control, format and bidi characters.
    for (const finding of findings) process.stdout.write(terminalLine(finding) + '\n');
    process.stdout.write(`${files.length} Markdown files, ${findings.length} findings\n`);
    process.exitCode = findings.length ? 1 : 0;
  }
}
