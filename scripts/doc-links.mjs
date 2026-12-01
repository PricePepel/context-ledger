#!/usr/bin/env node
// Card H23: every relative link in a tracked Markdown file names a file that exists, and
// a #fragment names a heading of that file (GitHub's anchor rules). Web links are not
// fetched. Run from the repository root: node scripts/doc-links.mjs [--json]
// Standard library only. Exit status 1 when a link is broken.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

/** GitHub's heading anchor: lowercase, drop punctuation but hyphens and underscores, spaces to hyphens. */
export function slug(heading) {
  return heading
    .replace(/`/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/gu, '-');
}

/** The text with fenced code blocks and inline code spans blanked, line count kept. */
export function prose(text) {
  const lines = text.split('\n');
  let fence = null;
  return lines.map(line => {
    const open = line.match(/^\s{0,3}(`{3,}|~{3,})/u);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
      return '';
    }
    if (open) { fence = open[1]; return ''; }
    return line.replace(/(`+)(?:(?!\1).)+?\1/gu, '');
  }).join('\n');
}

/** The anchors a Markdown file offers: its headings (repeats get -1, -2) and explicit ids. */
export function anchors(text) {
  const seen = new Map();
  const found = new Set();
  for (const line of prose(text).split('\n')) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u);
    if (heading) {
      const base = slug(heading[1]);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      found.add(count ? `${base}-${count}` : base);
    }
    for (const id of line.matchAll(/<a\s+(?:name|id)="([^"]+)"/gu)) found.add(id[1]);
  }
  return found;
}

/** The relative links of one Markdown file, with their line numbers. */
export function links(text) {
  const out = [];
  prose(text).split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gu)) out.push({ line: index + 1, target: match[1] });
    for (const match of line.matchAll(/<a\s[^>]*href="([^"]+)"/gu)) out.push({ line: index + 1, target: match[1] });
  });
  return out.filter(({ target }) => !/^[a-z][a-z0-9+.-]*:/iu.test(target));
}

// Links that are broken on purpose, each with its reason.
const allowed = new Map([
  ['AGENTS.md docs/strategy/', 'AGENTS.md section 1 names docs/strategy/ "when they exist on your base branch"'],
]);

export function check(root, files) {
  const cache = new Map();
  const anchorsOf = path => {
    if (!cache.has(path)) cache.set(path, anchors(readFileSync(join(root, path), 'utf8').replace(/\r\n/gu, '\n')));
    return cache.get(path);
  };
  const broken = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/gu, '\n');
    for (const { line, target } of links(text)) {
      if (allowed.has(`${file} ${target}`)) continue;
      const [rawPath, fragment] = target.split('#');
      let path;
      try { path = decodeURIComponent(rawPath); } catch { path = rawPath; }
      const resolved = path ? normalize(join(dirname(file), path)).split('\\').join('/') : file;
      if (resolved.startsWith('..')) { broken.push({ file, line, target, reason: 'outside the repository' }); continue; }
      if (!existsSync(join(root, resolved))) { broken.push({ file, line, target, reason: 'no such file' }); continue; }
      if (fragment && /\.md$/iu.test(resolved) && statSync(join(root, resolved)).isFile() && !anchorsOf(resolved).has(fragment.toLowerCase())) {
        broken.push({ file, line, target, reason: 'no such heading' });
      }
    }
  }
  return broken;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  const files = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const broken = check(root, files);
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(broken, null, 2) + '\n');
  else for (const b of broken) process.stdout.write(`${b.file}:${b.line}: ${JSON.stringify(b.target)} ${b.reason}\n`);
  process.stdout.write(`${files.length} Markdown files, ${broken.length} broken links\n`);
  process.exitCode = broken.length ? 1 : 0;
}
