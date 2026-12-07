// Card F2: what `ledger corrections --draft` leaves on a failed, killed or raced write, and
// which terms and IDs it refuses (Codex round 3 regressions, commit d92dbe0, after merge, and
// round 4 on PR #196; docs/evals/F2.md). Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { formatFinding } from '../../scripts/check.mjs';
import { skillProblems } from '../../scripts/skills.mjs';
import { draftFiles, writeDraft } from '../../src/corrections-draft.mjs';
import { checkCatalogue, classify } from '../../src/corrections.mjs';
import { childEnv, execute, kindOf, scratch, terms, writeAll } from './corrections-draft-fixtures.mjs';
import { assistant, cp, ledgerWith, run, user } from './corrections-fixtures.mjs';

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
    `writeDraft(${JSON.stringify(out)}, draftFiles(kind, ['escape']), (fd, text) => {`,
    '  writes += 1;',
    "  if (writes === 3) process.kill(process.pid, 'SIGKILL');",
    '  return writeFileSync(fd, text);',
    '});',
  ].join('\n');
  await assert.rejects(execute(process.execPath, ['--input-type=module', '-e', code], { env: childEnv }));
  const left = readdirSync(out).sort();
  assert.ok(left.includes(unfinished), `the folder says it is unfinished: ${left}`);
  await assert.rejects(run(join(dir, 'none.sqlite'), ['--draft', 'scope', '--out', out]), error => /holds a draft that was not finished \(DRAFT-NOT-FINISHED\.txt\); move out any file of your own, then delete that folder/u.test(error.stderr));
  assert.deepEqual(readdirSync(out).sort(), left, 'the command leaves the unfinished folder alone');
});

test('K2: if --out is replaced while writing, nothing more goes into the replacement and nothing in it is removed', t => {
  // Theirs holds a file, or a file where the draft needs a folder (so the next step would fail).
  for (const theirs of [['keep.txt'], ['keep.txt', 'scripts']]) {
    const dir = scratch(t);
    const out = join(dir, 'draft');
    let writes = 0;
    const counting = (fd, text) => {
      writes += 1;
      writeFileSync(fd, text);
    };
    // After the first file is closed (Windows will not rename a folder holding an open file).
    const swapping = () => {
      if (writes !== 1) return;
      renameSync(out, join(dir, 'moved'));
      mkdirSync(out);
      for (const name of theirs) writeFileSync(join(out, name), 'theirs');
    };
    assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), counting, swapping), /The output folder was replaced while the draft was written/u, theirs.join());
    assert.equal(writes, 1, 'nothing is written after the swap');
    assert.deepEqual(readdirSync(out, { recursive: true }).sort(), [...theirs].sort());
    for (const name of theirs) assert.equal(readFileSync(join(out, name), 'utf8'), 'theirs');
  }
});

test('K3: after a failed write, a file another process put inside --out is left, with --out', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  let writes = 0;
  const failing = (fd, text) => {
    writes += 1;
    if (writes === 1) writeFileSync(join(out, 'theirs.txt'), 'theirs');
    if (writes === 3) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return writeFileSync(fd, text);
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), failing), /no space The partial draft could not be removed entirely, so the output folder keeps DRAFT-NOT-FINISHED\.txt/u);
  // Codex round 4: the marker stays, since the folder could not be removed.
  assert.deepEqual(readdirSync(out, { recursive: true }).sort(), [unfinished, 'theirs.txt'], 'only what this call created is removed, and the folder says it is unfinished');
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

// Codex round 4 regressions (PR #196 at 242b625).
// Any character that does not print, other than a newline or tab.
const hidden = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

test('L1: a file that fails part way through its write is removed with the rest', t => {
  const dir = scratch(t);
  let writes = 0;
  const partial = (fd, text) => {
    writes += 1;
    if (writes !== 2) return writeFileSync(fd, text);
    writeFileSync(fd, text.slice(0, 10));
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  };
  assert.throws(() => writeDraft(join(dir, 'draft'), draftFiles(kindOf('unsafe-output', 'check'), terms), partial), error => error.message === 'no space', 'the error is the write\'s own, since everything was removed');
  assert.deepEqual(readdirSync(dir), [], 'the half-written file, the marker and --out are all removed');
});

test('L2: a folder inside --out replaced by a link is not written through, and nothing under it is removed', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  const files = new Map([['a/one.txt', '1'], ['b.txt', '2'], ['a/two.txt', '3']]);
  const swapping = path => {
    if (!path.endsWith('b.txt')) return;
    renameSync(join(out, 'a'), join(out, 'a-moved'));
    let linked = false;
    for (const type of process.platform === 'win32' ? ['junction', 'dir'] : ['dir']) {
      try {
        symlinkSync(outside, join(out, 'a'), type);
        linked = true;
        break;
      } catch { /* try the next kind of link */ }
    }
    // Without links, another folder in its place is the same replacement to the check.
    if (!linked) mkdirSync(join(out, 'a'));
  };
  assert.throws(() => writeDraft(out, files, undefined, swapping), /A folder inside the output folder was replaced while the draft was written; nothing more was written\. The partial draft could not be removed entirely, so the output folder keeps DRAFT-NOT-FINISHED\.txt/u);
  assert.deepEqual(readdirSync(outside), [], 'nothing was written at the link target');
  assert.deepEqual(readdirSync(out).sort(), [unfinished, 'a', 'a-moved'].sort(), 'b.txt is removed; the replaced folder and what moved are left, and the folder says it is unfinished');
  assert.deepEqual(readdirSync(join(out, 'a-moved')), ['one.txt']);
});

test('L3: the generated check prints no raw control, format or bidi character', async t => {
  const rtl = `a${cp(0x202e)}b`;
  const joiner = `x${cp(0x34f)}y`;
  const root = scratch(t);
  writeAll(root, draftFiles(kindOf('unsafe-output', 'check'), [rtl, joiner]));
  const stub = await import(pathToFileURL(join(root, 'scripts/check-rules/unsafe-output.mjs')).href);
  const found = [...stub.findings('a.md', `${rtl}\n${joiner}`)];
  assert.equal(found.length, 2);
  for (const finding of found) {
    assert.doesNotMatch(finding.message, hidden, 'the message holds no raw character');
    assert.doesNotMatch(formatFinding(finding), hidden, 'nor the printed line');
  }
  assert.match(found[0].message, /mentions "a\\u202eb";/u);
  assert.match(found[1].message, /mentions "x\\u034fy";/u);
  // Defence in depth: check.mjs escapes a raw message itself.
  assert.doesNotMatch(formatFinding({ path: 'p', line: 1, column: 1, rule: `r${cp(0x202e)}`, message: rtl }), hidden);
  const { stdout } = await execute(process.execPath, ['--test', '--test-reporter=tap', 'tests/scripts/check-rules/unsafe-output.test.mjs'], { cwd: root, env: childEnv });
  assert.match(stdout, /# fail 0/u);
});

test('L4: backticks and default-ignorable characters are shown by their code, so every term reads exactly', async t => {
  const tick = 'a`b';
  const joiner = `x${cp(0x34f)}y`;
  const quote = 'say "hi"';
  for (const home of ['check', 'agents', 'skill', 'rule']) {
    const files = draftFiles(kindOf('my-kind', home), [tick, joiner, quote]);
    for (const [path, text] of files) {
      if (path.endsWith('.mjs')) continue;
      assert.doesNotMatch(text, hidden, `${home} ${path}: nothing raw`);
      assert.match(text, /a\{U\+0060\}b/u, `${home} ${path}: the backtick is kept by its code`);
      assert.match(text, /x\{U\+034F\}y/u, `${home} ${path}: the joiner is shown by its code`);
    }
    if (home === 'skill') {
      const skill = files.get('skills/my-kind/SKILL.md');
      assert.match(skill, /say \{U\+0022\}hi\{U\+0022\}/u, 'a quote in a term is kept by its code in the description');
      assert.deepEqual(skillProblems('my-kind', skill), []);
    }
  }
  const root = scratch(t);
  writeAll(root, draftFiles(kindOf('my-kind', 'check'), [tick, joiner, quote]));
  const stub = await import(pathToFileURL(join(root, 'scripts/check-rules/my-kind.mjs')).href);
  assert.deepEqual(stub.terms, [tick, joiner, quote], 'the stub holds the exact terms');
});

// Codex round 5 regressions (PR #196 at f7a262a).
const failOnce = at => {
  let writes = 0;
  return (fd, text) => {
    writes += 1;
    if (writes === at) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return writeFileSync(fd, text);
  };
};

test('M1: a folder moved away after its last file is caught before the draft is called complete', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const files = draftFiles(kindOf('unsafe-output', 'check'), terms);
  const stub = join(out, 'scripts', 'check-rules', 'unsafe-output.mjs');
  const between = path => { if (path === stub) renameSync(join(out, 'scripts', 'check-rules'), join(out, 'moved')); };
  assert.throws(() => writeDraft(out, files, undefined, between), /moved or replaced while the draft was written\. The partial draft could not be removed entirely/u);
  assert.ok(existsSync(join(out, unfinished)), 'the folder still says it is unfinished');
});

test('M2: the rollback leaves another process\'s file at the marker\'s path', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const marker = join(out, unfinished);
  const between = path => {
    if (path !== marker) return;
    renameSync(marker, join(dir, 'away.txt'));
    writeFileSync(marker, 'theirs');
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'agents'), terms), undefined, between), /keeps DRAFT-NOT-FINISHED\.txt/u);
  assert.equal(readFileSync(marker, 'utf8'), 'theirs', 'their file is not removed');
});

test('M3: when --out itself cannot be removed, the marker is written again', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const busy = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), failOnce(3), undefined, busy), /no space The partial draft could not be removed entirely, so the output folder keeps DRAFT-NOT-FINISHED\.txt/u);
  assert.deepEqual(readdirSync(out), [unfinished], 'the folder left behind says it is unfinished');
});

// Codex round 6 regressions (PR #196 at cec04d0).
test('N1: when --out is replaced by a full folder before the cleanup removes it, the marker is not written into the replacement', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const swap = () => {
    renameSync(out, join(dir, 'moved'));
    mkdirSync(out);
    writeFileSync(join(out, 'theirs.txt'), 'theirs');
    rmdirSync(out);
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), failOnce(3), undefined, swap), /no space The output folder was moved or replaced during the cleanup/u);
  assert.deepEqual(readdirSync(out), ['theirs.txt'], 'nothing is written into their folder');
});

test('N2: a cleanup that leaves part of the draft writes the marker again when it was moved away', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const stub = join(out, 'scripts', 'check-rules', 'unsafe-output.mjs');
  const between = path => {
    if (path !== stub) return;
    renameSync(join(out, unfinished), join(dir, 'away.txt'));
    renameSync(join(out, 'scripts'), join(out, 'moved'));
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), /keeps DRAFT-NOT-FINISHED\.txt/u);
  assert.ok(existsSync(join(out, unfinished)), 'the error is true: the marker is there');
  assert.ok(existsSync(join(out, 'moved')), 'the moved folder is left');
});

test('N3: a file that appears beside the draft stops it from being called complete', t => {
  for (const where of ['', 'scripts']) {
    const dir = scratch(t);
    const out = join(dir, 'draft');
    const stub = join(out, 'scripts', 'check-rules', 'unsafe-output.mjs');
    const between = path => { if (path === stub) writeFileSync(join(out, where, 'theirs.txt'), 'theirs'); };
    assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), /not part of the draft appeared in the output folder.*keeps DRAFT-NOT-FINISHED\.txt/u, where || 'out');
    assert.equal(readFileSync(join(out, where, 'theirs.txt'), 'utf8'), 'theirs', 'their file stays');
    assert.ok(existsSync(join(out, unfinished)), 'the folder says it is unfinished');
  }
});

// Codex round 7 regressions (PR #196 at 32aeb95).
const stubOf = out => join(out, 'scripts', 'check-rules', 'unsafe-output.mjs');

test('N4: a folder made unreadable during the write does not stop the cleanup from restoring the marker', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and a non-root user' : false }, t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const locked = join(out, 'scripts', 'check-rules');
  const between = path => {
    if (path !== stubOf(out)) return;
    renameSync(join(out, unfinished), join(dir, 'away.txt'));
    chmodSync(locked, 0o000);
  };
  try {
    assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), /keeps DRAFT-NOT-FINISHED\.txt/u);
    assert.ok(existsSync(join(out, unfinished)), 'the marker is written again');
  } finally {
    // So the scratch folder can be removed.
    try { chmodSync(locked, 0o755); } catch {}
  }
});

test('N5: a file changed in place after it was written stops the draft from being called complete', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const between = path => { if (path === stubOf(out)) writeFileSync(path, ''); };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), error => error.message === 'A file inside the output folder was changed while the draft was written.');
  assert.ok(!existsSync(out), 'everything this call made is removed, so the command can be run again');
});

test('N6: a folder put at the marker\'s path is not reported as the marker', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const between = path => {
    if (path !== stubOf(out)) return;
    renameSync(join(out, unfinished), join(dir, 'away.txt'));
    mkdirSync(join(out, unfinished));
  };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), /could not be written into the output folder; move out any file of your own, then delete the folder by hand/u);
});

// Codex round 8 regressions (PR #196 at 8244576).
test('N7: a folder named like the marker does not make --out an unfinished draft', async t => {
  const dir = scratch(t);
  const out = join(dir, 'work');
  mkdirSync(join(out, unfinished), { recursive: true });
  await assert.rejects(run(join(dir, 'none.sqlite'), ['--draft', 'scope', '--out', out]), error => /already exists; choose a new folder\./u.test(error.stderr) && !/not finished/u.test(error.stderr));
});

test('N8: a label with a lone surrogate, written as U+FFFD, still counts as written', t => {
  const out = join(scratch(t), 'draft');
  writeDraft(out, draftFiles(kindOf('unsafe-output', 'check', { label: `half ${String.fromCharCode(0xd800)} pair` }), terms));
  assert.ok(!existsSync(join(out, unfinished)), 'the draft is complete');
});

// Codex round 9 regression (PR #196 at 32061d6).
test('N9: a kind\'s own signal that sorted corrections into it is named in the draft', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Write the intro.'], ['assistant', 'Done.'], ['user', 'No, make it my voice.']] },
    { turns: [['user', 'Write the outro.'], ['assistant', 'Done.'], ['user', 'Again, make it my voice.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'draft');
  await run(path, ['--draft', 'your-voice', '--out', out]);
  assert.match(readFileSync(join(out, 'README.md'), 'utf8'), /`make it my voice`/u);
});

// Codex round 10 regressions (PR #196 at 8cdfb6f).
test('N10: a folder kept with another process\'s file in it says to move that file out before deleting', async t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const between = path => { if (path === stubOf(out)) writeFileSync(join(out, 'theirs.txt'), 'theirs'); };
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), undefined, between), /keeps DRAFT-NOT-FINISHED\.txt; move out any file of your own, then delete the folder by hand\./u);
  await assert.rejects(run(join(dir, 'none.sqlite'), ['--draft', 'scope', '--out', out]), error => /move out any file of your own, then delete that folder/u.test(error.stderr));
  assert.equal(readFileSync(join(out, 'theirs.txt'), 'utf8'), 'theirs');
  // Codex round 11: the marker itself says so too, for someone who opens it in a file browser.
  assert.match(readFileSync(join(out, unfinished), 'utf8'), /Move out any file of your own, then delete this folder/u);
});

test('N11: a term with half of a surrogate pair is refused', () => {
  assert.throws(() => draftFiles(kindOf('unsafe-output', 'check'), [`x${String.fromCharCode(0xd800)}`]), /half of a surrogate pair.*rules\/correction-kinds\.json/u);
});

test('M4: a backtick in a term is written by its code in the skill description too', () => {
  const skill = draftFiles(kindOf('my-kind', 'skill'), ['a`b']).get('skills/my-kind/SKILL.md');
  const description = skill.split('\n').find(line => line.startsWith('description:'));
  assert.doesNotMatch(description, /`/u);
  assert.match(description, /a\{U\+0060\}b/u);
  assert.deepEqual(skillProblems('my-kind', skill), []);
});
