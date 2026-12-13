// Card H26: the repository hygiene files from the 2026-12-01 GitHub setup audit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = path => readFileSync(join(repo, path), 'utf8').replace(/\r\n/g, '\n');

test('card H26 E1: CODEOWNERS asks for review on signing, export, secrets, tokens (H31: and their ACL check), security tests, CI and AGENTS.md', () => {
  const rules = read('.github/CODEOWNERS').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const owners = new Map(rules.map(line => {
    const [path, ...names] = line.split(/\s+/u);
    return [path, names];
  }));
  for (const path of ['/src/sign.mjs', '/src/export.mjs', '/src/secrets.mjs', '/src/token.mjs', '/src/token-acl.mjs', '/tests/security/', '/.github/', '/AGENTS.md']) {
    assert.deepEqual(owners.get(path), ['@PricePepel'], path);
  }
  for (const path of owners.keys()) assert.ok(existsSync(join(repo, path)), `${path} exists, so the rule still guards something`);
});

test('card H26 E2: SECURITY.md sends reports to private vulnerability reporting and publishes no address', () => {
  const text = read('SECURITY.md');
  assert.match(text, /private vulnerability reporting/iu);
  assert.match(text, /github\.com\/PricePepel\/context-ledger\/security\/advisories\/new/u);
  assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.]+/u, 'no email address');
});

test('card H26 E3: .gitattributes defaults to LF and keeps the per-path rules', () => {
  const lines = read('.gitattributes').split('\n').filter(line => line && !line.startsWith('#'));
  assert.equal(lines[0], '* text=auto eol=lf');
  for (const rule of ['*.sh text eol=lf', 'bin/* text eol=lf']) assert.ok(lines.includes(rule), rule);
});

test('card H26 E4: key, certificate and database files are ignored', () => {
  const names = ['deploy.pem', 'nested/dir/id.key', 'cache/ledger.db'];
  const ignored = execFileSync('git', ['check-ignore', '--no-index', ...names], { cwd: repo, encoding: 'utf8' });
  assert.deepEqual(ignored.trim().split(/\r?\n/u), names);
});

test('card H26 E5: the e2e workflow reads the repository only and keeps no token on disk', () => {
  for (const name of ['e2e.yml', 'clean-install.yml', 'runtime.yml']) {
    const text = read(`.github/workflows/${name}`);
    assert.match(text, /^permissions:\n {2}contents: read$/mu, `${name}: top-level read-only permissions`);
    const checkouts = text.match(/uses: actions\/checkout@\S+/gu) ?? [];
    const pinned = text.match(/uses: actions\/checkout@\S+\n\s+with:\n\s+persist-credentials: false/gu) ?? [];
    assert.ok(checkouts.length > 0, name);
    assert.equal(pinned.length, checkouts.length, `${name}: every checkout drops its credentials`);
  }
});
