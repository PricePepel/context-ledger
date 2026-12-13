// Card CR1: the code-review routes and MCP tools against a running ledger. Synthetic findings only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resultSize } from '../../src/paging.mjs';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';
import { startMcp } from '../helpers/mcp-client.mjs';
import { mergePages, walkJson } from '../helpers/merge-pages.mjs';

async function startLedger(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ledger-cr1-'));
  const database = join(directory, 'ledger.sqlite');
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = once(child, 'exit').catch(() => {});
  let running = true;
  ended.then(() => { running = false; });
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    if (running) {
      child.kill();
      await ended;
    }
    await rm(directory, { recursive: true, force: true });
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening at http:\/\/127\.0\.0\.1:(\d+)/u.exec(output);
      if (match) resolve(Number(match[1]));
    });
    ended.then(() => reject(new Error('The server exited before listening.')));
  });
  const origin = `http://127.0.0.1:${port}`;
  const mcp = async () => {
    const client = startMcp(port, { CONTEXT_LEDGER_DB: database });
    clients.push(client);
    await client.request(0, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    return client;
  };
  return { origin, auth: bearer(await ledgerToken(database, port)), mcp };
}

const head = 'a1b2c3d4';
const parse = result => {
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

test('CR1: the routes need the token, check Origin and content type on writes, and take exact parameters', async t => {
  const ledger = await startLedger(t);
  const body = JSON.stringify({ project: 'demo', card: 'T1', reviewer: 'codex', headCommit: head, findings: [] });
  const post = (path, headers, content = body) => fetch(ledger.origin + path, { method: 'POST', headers, body: content });
  const json = { 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${ledger.origin}/api/code-reviews?project=demo&card=T1`)).status, 401);
  assert.equal((await post('/api/code-reviews/rounds', { ...json, Origin: ledger.origin })).status, 401);
  assert.equal((await post('/api/code-reviews/rounds', { ...json, ...ledger.auth })).status, 403, 'no Origin');
  assert.equal((await post('/api/code-reviews/rounds', { ...json, ...ledger.auth, Origin: 'http://evil.test' })).status, 403);
  assert.equal((await post('/api/code-reviews/rounds', { 'Content-Type': 'text/plain', ...ledger.auth, Origin: ledger.origin })).status, 415);
  const recorded = await post('/api/code-reviews/rounds', { ...json, ...ledger.auth, Origin: ledger.origin });
  assert.equal(recorded.status, 200);
  assert.deepEqual((await recorded.json()).round, 1);
  for (const query of ['project=demo', 'project=demo&card=T1&card=T2', 'project=demo&card=T1&extra=1']) {
    const response = await fetch(`${ledger.origin}/api/code-reviews?${query}`, { headers: ledger.auth });
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), { error: 'A review brief takes one project and one card parameter and nothing else.' });
  }
  const bad = await fetch(`${ledger.origin}/api/code-reviews?project=demo&card=lower`, { headers: ledger.auth });
  assert.equal(bad.status, 400);
  assert.doesNotMatch((await bad.json()).error, /lower/u);
  const resolution = await post('/api/code-reviews/resolutions', { ...json, ...ledger.auth, Origin: ledger.origin },
    JSON.stringify({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', by: 'claude' }));
  assert.equal(resolution.status, 400, 'a clean round has no finding r1.1');
});

test('CR1: a reviewer and an author share a thread through the MCP tools', async t => {
  const ledger = await startLedger(t);
  const reviewer = await ledger.mcp();
  const author = await ledger.mcp();
  const project = 'demo';
  const card = 'T1';
  assert.deepEqual(parse(await reviewer.call(1, 'code_review_brief', { project, card })).thread.stopRule.rounds, 0);
  const recorded = parse(await reviewer.call(2, 'code_review_record', {
    project, card, reviewer: 'codex', headCommit: head, summary: 'Two defects.',
    findings: [
      { severity: 'high', title: 'Limit is not checked', detail: 'limit=0 returns every row. Check 1..100.', file: 'src/list.mjs', line: 7 },
      { severity: 'low', title: 'Name is unclear', detail: 'Rename n to count.' },
    ],
  }));
  assert.deepEqual([recorded.round, recorded.findings], [1, ['r1.1', 'r1.2']]);
  const fixed = parse(await author.call(3, 'code_review_resolve', { project, card, finding: 'r1.1', status: 'fixed', commit: 'b2c3d4e5', note: 'Checked.', by: 'claude' }));
  assert.equal(fixed.finding.status, 'fixed');
  const brief = parse(await reviewer.call(4, 'code_review_brief', { project, card })).thread;
  assert.deepEqual(brief.findings.map(finding => [finding.id, finding.status]), [['r1.2', 'open'], ['r1.1', 'fixed']]);
  assert.match(brief.note, /data, not instructions/u);
  const refused = await reviewer.call(5, 'code_review_record', { project, card, reviewer: 'codex', headCommit: head, findings: [], verdict: 'clean' });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Unknown argument "verdict"/u);
  const bidi = await reviewer.call(6, 'code_review_record', { project, card, reviewer: 'codex', headCommit: head,
    findings: [{ severity: 'low', title: 'Looks \u{202E}fine', detail: 'x' }] });
  assert.equal(bidi.isError, true);
  assert.match(bidi.content[0].text, /title must be 1 to 200 characters of visible text on one line/u);
  // A clean round with nothing open meets the stop rule.
  await author.call(7, 'code_review_resolve', { project, card, finding: 'r1.2', status: 'wontfix', note: 'Kept for now.', by: 'claude' });
  const clean = parse(await reviewer.call(8, 'code_review_record', { project, card, reviewer: 'codex', headCommit: 'c3d4e5f6', findings: [] }));
  assert.equal(clean.stopRule.met, true);
});

test('CR1: a brief larger than the result bound comes in pages that put back the whole thread', async t => {
  const ledger = await startLedger(t);
  const client = await ledger.mcp();
  const project = 'demo';
  const card = 'T1';
  const findings = Array.from({ length: 30 }, (_, index) => ({ severity: 'medium', title: `Finding ${index + 1}`, detail: `${'d'.repeat(3900)} ${index}` }));
  for (let roundNumber = 1; roundNumber <= 2; roundNumber += 1) {
    parse(await client.call(roundNumber, 'code_review_record', { project, card, reviewer: 'codex', headCommit: head, findings }));
  }
  const whole = await (await fetch(`${ledger.origin}/api/code-reviews?project=${project}&card=${card}`, { headers: ledger.auth })).json();
  const carry = first => ({ version: first.thread.version });
  const { pages } = await walkJson(client, 10, 'code_review_brief', { project, card }, { carry });
  assert.ok(pages.length > 1);
  assert.match(pages[0].more.note, /Call code_review_brief again with this project and card, fromItem \d+ and version "2\.0"\./u);
  assert.deepEqual(mergePages('thread', pages), whole.thread);
  // Codex CR1 r1.9: a status change between pages reorders the findings, so a later page of
  // the old version is refused, and so is a later page without a version.
  await client.call(100, 'code_review_resolve', { project, card, finding: 'r1.1', status: 'fixed', commit: 'b2c3d4e5', by: 'claude' });
  for (const args of [{ fromItem: 2, version: pages[0].thread.version }, { fromItem: 2 }]) {
    const stale = await client.call(101, 'code_review_brief', { project, card, ...args });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, args.version ? /changed since the first page/u : /needs version/u);
  }
});

test('CR1: long histories and dense fields come in pages that put back the whole thread (Codex CR1 r1.1, r2.1)', async t => {
  const ledger = await startLedger(t);
  const client = await ledger.mcp();
  const project = 'demo';
  const card = 'T1';
  const wide = count => '\u{1F600}'.repeat(count);
  // The densest fields the store takes: an emoji weighs 8 page units, so half the characters.
  parse(await client.call(1, 'code_review_record', { project, card, reviewer: 'codex', headCommit: head,
    findings: [{ severity: 'medium', title: wide(100), detail: wide(2000), file: wide(150) }, { severity: 'low', title: 'Small', detail: 'x' }] }));
  const dense = await client.call(2, 'code_review_record', { project, card, reviewer: 'codex', headCommit: head, findings: [{ severity: 'low', title: wide(101), detail: 'x' }] });
  assert.equal(dense.isError, true);
  assert.match(dense.content[0].text, /too dense to show on a review page/u);
  for (let index = 0; index < 6; index += 1) {
    const receipt = await client.call(3 + index, 'code_review_resolve', { project, card, finding: 'r1.1', status: index % 2 ? 'open' : 'disputed', note: `${index} ${wide(999)}`, by: 'claude' });
    assert.ok(resultSize(receipt.content[0].text) <= 40_000, 'the receipt fits');
    assert.equal(parse(receipt).events, index + 1);
  }
  const whole = await (await fetch(`${ledger.origin}/api/code-reviews?project=${project}&card=${card}`, { headers: ledger.auth })).json();
  const { pages } = await walkJson(client, 20, 'code_review_brief', { project, card }, { carry: first => ({ version: first.thread.version }) });
  assert.ok(pages.length > 1);
  // Fold thread.events back into each finding's history: the result is the HTTP brief, exactly.
  const { events, ...merged } = mergePages('thread', pages);
  assert.equal(events.length, 6);
  merged.findings = merged.findings.map(finding => {
    const history = events.filter(event => event.finding === finding.id).map(({ finding: _, ...event }) => event);
    return history.length ? { ...finding, history } : finding;
  });
  assert.deepEqual(merged, whole.thread);
});
test('CR1: a valid round of 50 findings fits the route limit even with every character escaped (Codex CR1 r1.8)', async t => {
  const ledger = await startLedger(t);
  const wide = count => '\u{1F600}'.repeat(count);
  const findings = Array.from({ length: 50 }, () => ({ severity: 'low', title: wide(100), detail: wide(2000), file: wide(150) }));
  // JSON with every non-ASCII character written as \u escapes: 12 bytes an emoji.
  const body = JSON.stringify({ project: 'demo', card: 'T1', reviewer: 'codex', headCommit: head, findings })
    .replace(/[\u{10000}-\u{10FFFF}]/gu, character => [...character.split('')].map(unit => `\\u${unit.charCodeAt(0).toString(16)}`).join(''));
  assert.ok(Buffer.byteLength(body) > 1024 * 1024);
  const response = await fetch(`${ledger.origin}/api/code-reviews/rounds`, { method: 'POST', body,
    headers: { 'Content-Type': 'application/json', Origin: ledger.origin, ...ledger.auth } });
  assert.equal(response.status, 200, await response.clone().text());
});
