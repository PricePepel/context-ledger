// Card W2 merged with P4d and P4e (2026-11-30): W2's shared rule table and every-lead
// free-text candidates, beside P4d's and P4e's copy search, each kept. These tests hold the
// other side's rules on the merged scanner. Synthetic values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as sessionModule from '../../src/redact-session.mjs';
import { copyBudgetMessage, maxEntryUnits } from '../../src/secret-copies.mjs';
import { candidates, findSecrets, scannerName } from '../../src/secrets.mjs';

const { redactSession } = sessionModule;
const session = (...texts) => ({
  id: 'b'.repeat(64), provider: 'codex', source: 'merge.jsonl',
  messages: texts.map((text, index) => ({ role: 'user', line: index + 1, text })),
});

test('W2 x P4d: a free-text candidate still carries the quote before Bearer, for the copy search', () => {
  const text = '{"Authorization": "Bearer Zx81kQp2Lm47"}';
  const tail = candidates(text).find(candidate => candidate.kind === 'bearer-token');
  assert.equal(tail.quote, '"', 'P4d reads the quoted value through it');
  assert.notEqual(tail.coreEnd, undefined, 'and W2 still bounds the assignment itself');
});

test('W2 x P4d: a Bearer value far into a password line keeps its own tail, as on main', () => {
  // Review W2-26: the copy search kept one free-text tail per line, across both rules, so a
  // Bearer value past the first tail's 64 Ki read stayed readable in a later message. It keeps
  // one tail per rule per line, as main does.
  const filler = 'x'.repeat(70_000);
  for (const line of [`password=Zx81kQp2Lm47 ${filler} Authorization: Bearer Hq52rTy8Bn31`,
    `Authorization: Bearer Hq52rTy8Bn31 ${filler} password=Zx81kQp2Lm47`]) {
    const later = redactSession(session(line, 'copied Zx81kQp2Lm47 and Hq52rTy8Bn31')).session.messages[1].text;
    assert.ok(!later.includes('Zx81kQp2Lm47'), later);
    assert.ok(!later.includes('Hq52rTy8Bn31'), later);
  }
});

test('W2 x P4d: copies of both values on one line are removed from a later message', () => {
  const { session: redacted } = redactSession(session(
    'set api_token=Zx81kQp2Lm47 password=Wq93hTr5Nv60',
    'later: Zx81kQp2Lm47 and Wq93hTr5Nv60 again'));
  const later = redacted.messages[1].text;
  assert.ok(!later.includes('Zx81kQp2Lm47'), later);
  assert.ok(!later.includes('Wq93hTr5Nv60'), later);
});

test('W2 x P4e: a line of many assignments is redacted, not refused by the entry budget', () => {
  // W2 reads every lead on a line. The copy search still takes one free-text tail per line,
  // as before W2, so its entries stay linear; one tail per lead, each to the line end, would
  // add far more than the session budget.
  const leads = 4000;
  const line = Array.from({ length: leads }, (_, i) => `pwd=Vk${String(i).padStart(6, '0')}x`).join(' ');
  assert.ok((leads * line.length) / 2 > maxEntryUnits, 'one tail per lead would pass the budget');
  const { session: redacted, findings } = redactSession(session(line));
  assert.equal(findings.length, 1);
  assert.ok(!redacted.messages[0].text.includes('Vk000000x'));
  assert.ok(!redacted.messages[0].text.includes(`Vk${String(leads - 1).padStart(6, '0')}x`));
});

test('H18 split: the session redaction module carries the scanner and the name it signs with', () => {
  assert.equal(sessionModule.scannerName, scannerName);
  assert.equal(sessionModule.findSecrets, findSecrets);
  assert.match(copyBudgetMessage, /not redacted and nothing was signed/u);
});
