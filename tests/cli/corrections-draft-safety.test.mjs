// Card F2: what `ledger corrections --draft` leaves on a failed, killed or raced write, and
// which terms and IDs it refuses (Codex round 3 regressions, commit d92dbe0, after merge;
// docs/evals/F2.md). Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { skillProblems } from '../../scripts/skills.mjs';
import { draftFiles, writeDraft } from '../../src/corrections-draft.mjs';
import { checkCatalogue, classify } from '../../src/corrections.mjs';
import { childEnv, execute, kindOf, scratch, terms, writeAll } from './corrections-draft-fixtures.mjs';
import { assistant, cp, run, user } from './corrections-fixtures.mjs';

const unfinished = 'DRAFT-NOT-FINISHED.txt';
const draftModule = new URL('../../src/corrections-draft.mjs', import.meta.url).href;

test('K1: a process killed while writing leaves --out marked unfinished, and the command says so', async t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const code = [
    "import { writeFileSync } from 'node:fs';",
    `import { draftFiles, writeDraft } from ${JSON.stringify(draftModule)};`,
    "const kind = { id: 'unsafe-output', label: 'Unsafe', home: 'check', repeated: true, corrections: 2, sessions: 2, citations: [] };",
    'let writes = 0;',
    `writeDraft(${JSON.stringify(out)}, draftFiles(kind, ['escape']), (...args) => {`,
    '  writes += 1;',
    "  if (writes === 3) process.kill(process.pid, 'SIGKILL');",
    '  return writeFileSync(...args);',
    '});',
  ].join('\n');
  await assert.rejects(execute(process.execPath, ['--input-type=module', '-e', code], { env: childEnv }));
  const left = readdirSync(out).sort();
  assert.ok(left.includes(unfinished), `the folder says it is unfinished: ${left}`);
  await assert.rejects(run(join(dir, 'none.sqlite'), ['--draft', 'scope', '--out', out]), error => /holds a draft that was not finished \(DRAFT-NOT-FINISHED\.txt\); delete that folder/u.test(error.stderr));
  assert.deepEqual(readdirSync(out).sort(), left, 'the command leaves the unfinished folder alone');
});

test('K2: if --out is replaced while writing, nothing more goes into the replacement and nothing in it is removed', t => {
  // Theirs holds a file, or a file where the draft needs a folder (so the next step would fail).
  for (const theirs of [['keep.txt'], ['keep.txt', 'scripts']]) {
    const dir = scratch(t);
    const out = join(dir, 'draft');
    let writes = 0;
    const swapping = (path, ...rest) => {
      writes += 1;
      writeFileSync(path, ...rest);
      if (writes !== 1) return;
      renameSync(out, join(dir, 'moved'));
      mkdirSync(out);
      for (const name of theirs) writeFileSync(join(out, name), 'theirs');
    };
    assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), swapping), /The output folder was replaced while the draft was written/u, theirs.join());
    assert.equal(writes, 1, 'nothing is written after the swap');
    assert.deepEqual(readdirSync(out, { recursive: true }).sort(), [...theirs].sort());
    for (const name of theirs) assert.equal(readFileSync(join(out, name), 'utf8'), 'theirs');
  }
});

test('K3: after a failed write, a file another process put inside --out is left, with --out', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  let writes = 0;
  const failing = (path, ...rest) => {
    writes += 1;
    if (writes === 1) writeFileSync(join(out, 'theirs.txt'), 'theirs');
    if (writes === 3) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return writeFileSync(path, ...rest);
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), failing), /no space/u);
  assert.deepEqual(readdirSync(out, { recursive: true }), ['theirs.txt'], 'only what this call created is removed');
});

test('K4: a draft names and matches the terms exactly as F1 matched them', async t => {
  const curly = `don${cp(0x2019)}t`;
  const catalogue = checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [{ id: 'my-kind', label: 'Mine', home: 'check', terms: ['two  spaces', curly] }] });
  const messages = ['No, two  spaces here.', `No, ${curly} do that.`, "No, don't do that."];
  for (const text of messages) assert.equal(classify(user(text), assistant, catalogue), 'my-kind', `F1 matches ${text}`);
  for (const home of ['check', 'agents', 'skill', 'rule']) {
    const files = draftFiles(kindOf('my-kind', home), [' two  spaces ', curly]);
    assert.match(files.get('README.md'), /`two {2}spaces`, `don't`/u, `${home}: the README names the terms F1 matched`);
    if (home === 'skill') assert.deepEqual(skillProblems('my-kind', files.get('skills/my-kind/SKILL.md')), []);
  }
  const root = scratch(t);
  writeAll(root, draftFiles(kindOf('my-kind', 'check'), [' two  spaces ', curly]));
  const stub = await import(pathToFileURL(join(root, 'scripts/check-rules/my-kind.mjs')).href);
  assert.deepEqual(stub.terms, catalogue.kinds[0].terms);
  for (const text of messages) assert.equal(stub.findings('a.md', text).length, 1, `the stub matches ${text}`);
  assert.equal(stub.findings('a.md', `x ${curly}`)[0].column, 3, 'the column is unchanged');
  const { stdout } = await execute(process.execPath, ['--test', '--test-reporter=tap', 'tests/scripts/check-rules/my-kind.test.mjs'], { cwd: root, env: childEnv });
  assert.match(stdout, /# fail 0/u);
});

test('K5: a term that draws nothing, such as the blank braille pattern, is refused', () => {
  for (const point of [0x2800, 0x3164, 0x115f]) {
    assert.throws(() => draftFiles(kindOf('unsafe-output', 'check'), ['escape', cp(point)]), /Kind unsafe-output has a term with no visible character; change it in rules\/correction-kinds\.json\./u, point.toString(16));
  }
});

test('K6: an ID whose generated file name passes 255 characters is refused before anything is written', t => {
  assert.throws(() => draftFiles(kindOf('a'.repeat(247), 'check'), ['x']), /would name a file longer than 255 characters, which file systems refuse; shorten its ID in rules\/correction-kinds\.json\./u);
  const dir = scratch(t);
  const id = 'a'.repeat(246);
  writeDraft(join(dir, 'draft'), draftFiles(kindOf(id, 'check'), ['x']));
  assert.ok(existsSync(join(dir, 'draft', 'tests', 'scripts', 'check-rules', `${id}.test.mjs`)), 'a 255-character name is written');
});

test('K7: a check term holding a line break is refused, since the stub reads one line at a time', () => {
  assert.throws(() => draftFiles(kindOf('unsafe-output', 'check'), [`two${cp(0x0a)}lines`]), /holds a line break.*rules\/correction-kinds\.json/u);
  assert.match(draftFiles(kindOf('unsafe-output', 'agents'), [`two${cp(0x0a)}lines`]).get('README.md'), /`two\{U\+000A\}lines`/u, 'other homes show it by its code');
});
