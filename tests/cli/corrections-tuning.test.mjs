// Card F6: catalogue tuning on real history (counts only in docs/evals/F6.md). Synthetic sessions only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCatalogue, classify, correctionsReport, findCorrections } from '../../src/corrections.mjs';
import { assistant, catalogue, user } from './corrections-fixtures.mjs';

const asking = { role: 'assistant', text: 'Shall I push it now?  ', line: 0, key: 'q' };
const kind = (extra = {}) => ({ id: 'voice', label: 'Voice', home: 'skill', terms: ['tone'], ...extra });

test('T1: a kind\'s own signals mark a correction and sort it into that kind', () => {
  const own = checkCatalogue({ signals: { start: [], anywhere: [] }, kinds: [kind({ signals: ['make it my voice'] })] });
  assert.equal(classify(user('Make it my voice please'), assistant, own), 'voice');
  assert.equal(classify(user('Fix the tone'), assistant, own), undefined, 'a term alone is still no signal');
  assert.equal(classify(user('Make it my voice'), assistant, catalogue), 'your-voice', 'the committed catalogue');
  assert.throws(() => checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [kind({ signals: 'my voice' })] }), /voice\.signals/);
  assert.throws(() => checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [kind({ signals: [''] })] }), /voice\.signals/);
  assert.throws(() => checkCatalogue({ signals: { start: [], anywhere: [] }, kinds: [kind()] }), /at least one/, 'no signal anywhere is still refused');
  assert.equal(classify(user('Fine, but make it my voice'), assistant, own), 'voice', 'an own signal counts mid-message');
  assert.equal(classify(user('x'.repeat(301) + ' make it my voice'), assistant, own), undefined, 'but not past 300 code points');
  const ordered = checkCatalogue({ signals: { start: [], anywhere: [] }, kinds: [{ id: 'first', label: 'F', home: 'rule', terms: ['please'] }, kind({ signals: ['make it my voice'] })] });
  assert.equal(classify(user('Make it my voice please'), assistant, ordered), 'first', 'an earlier kind with a matching term still wins');
});

test('T2: every own signal in the committed catalogue sorts into its own kind', () => {
  for (const entry of catalogue.kinds) {
    for (const phrase of entry.signals) assert.equal(classify(user(`${phrase}.`), assistant, catalogue), entry.id, phrase);
  }
});

test('T3: "no" right after the agent asks a question is an answer, not a correction', () => {
  assert.equal(classify(user('No, wait for him'), asking, catalogue), undefined);
  assert.equal(classify(user('Nope, leave it'), asking, catalogue), undefined);
  assert.equal(classify(user('No, wait for him'), assistant, catalogue), null, 'after a statement it still counts');
  assert.equal(classify(user('There is no update'), assistant, catalogue), undefined, 'startUnlessAsked phrases count only at the start');
  assert.equal(classify(user("No, don't push"), asking, catalogue), 'git-workflow', 'another signal still counts after a question');
  const question = { ...asking, text: 'Is it done? Yes.' };
  assert.equal(classify(user('No, the tests'), question, catalogue), 'tests-and-evals', 'only a turn that ends with the question mark');
  assert.throws(() => checkCatalogue({ signals: { start: [], anywhere: [], startUnlessAsked: 'no' }, kinds: [kind()] }), /startUnlessAsked/);
  const only = checkCatalogue({ signals: { start: [], anywhere: [], startUnlessAsked: ['no'] }, kinds: [kind()] });
  assert.equal(classify(user('No, the tone'), assistant, only), 'voice', 'startUnlessAsked alone is enough signal');
});

test('T4: questions that only use a signal word are not corrections', () => {
  assert.equal(classify(user('Question: instead of using a queue, can we use pipes?'), assistant, catalogue), undefined);
  assert.equal(classify(user("Don't we have it already?"), assistant, catalogue), undefined);
  assert.equal(classify(user('Do we not have it already?'), assistant, catalogue), undefined);
  assert.equal(classify(user('Do not push it'), assistant, catalogue), 'git-workflow', 'the exception is the question form only');
  assert.equal(classify(user('The layout is red, instead it should be orange'), assistant, catalogue), 'visual-design', 'a bare "instead" still counts');
});

test('T5: the kinds added from real history sort their own phrasing', () => {
  assert.equal(classify(user('Just use my chrome'), assistant, catalogue), 'use-my-tools');
  assert.equal(classify(user('Pls explain it in plain english'), assistant, catalogue), 'plain-language');
  assert.equal(classify(user('Explain it in an adhd-friendly way'), assistant, catalogue), 'plain-language');
  assert.equal(classify(user('I meant the other file'), assistant, catalogue), 'misread-request', '"i meant" is a signal on its own');
  assert.equal(classify(user('Try again'), assistant, catalogue), 'misread-request');
  assert.equal(classify(user("Don't make up facts, use my chrome"), assistant, catalogue), 'no-made-up-facts', 'no-made-up-facts comes before use-my-tools');
  assert.equal(classify(user('Can you check the GoogleChrome release notes?'), assistant, catalogue), undefined, 'naming a browser is not a preference');
  assert.equal(classify(user('Should I always run the tests first?'), assistant, catalogue), undefined);
  assert.equal(classify(user("Don't make up facts"), assistant, catalogue), 'no-made-up-facts');
  assert.equal(classify(user('It still looks off, the spacing'), assistant, catalogue), 'visual-design');
  assert.equal(classify(user('Redo it'), assistant, catalogue), null, 'a new signal without a kind is not sorted');
});

test('T6: a correction copied into a forked session counts once, by its record UUID key', () => {
  const say = (key, text) => [assistant, { role: 'user', text, line: 1, key }];
  const session = (id, ...messages) => ({ id: id.repeat(64), messages: messages.flat() });
  const result = findCorrections([
    session('b', say('u:1', "Don't push yet."), say('u:2', 'No, the tests.'), say('u:4', 'You forgot it.')),
    session('a', say('u:1', "Don't push yet."), say('u:3', "Don't push yet."), say('u:4', 'You forgot it.')),
    session('c', say('', "Don't push yet."), say(undefined, "Don't push yet.")),
  ], catalogue);
  assert.equal(result.copies, 2, 'u:1 and u:4 in session a are copies');
  assert.equal(result.corrections, 6, 'equal words under another key, or with no key, still count');
  assert.equal(result.unsorted, 1, 'an unsorted copy is not counted as unsorted again');
  assert.deepEqual(result.kinds.map(entry => [entry.id, entry.sessions, entry.corrections]), [['git-workflow', 3, 4], ['tests-and-evals', 1, 1]]);
  const push = result.kinds[0].citations.map(citation => [citation.sessionId[0], citation.key ?? null]);
  assert.deepEqual(push, [['b', 'u:1'], ['a', 'u:3'], ['c', ''], ['c', null]], 'the newest session keeps the citation; the copy adds none');
  assert.match(correctionsReport(result), /^corrections: 6 in 3 sessions \(1 not sorted, 2 copies from forked sessions left out\)$/mu);
  const one = findCorrections([session('b', say('u:1', "Don't push.")), session('a', say('u:1', "Don't push."))], catalogue);
  assert.match(correctionsReport(one), /\(0 not sorted, 1 copy from forked sessions left out\)/u);
  const none = findCorrections([session('b', say('u:1', "Don't push."))], catalogue);
  assert.equal(none.copies, 0);
  assert.match(correctionsReport(none), /^corrections: 1 in 1 session \(0 not sorted\)$/mu, 'no copy note when there are none');
});

test('T7: only u: keys name the same record; h:, legacy l: and repeats in one session never make a copy', () => {
  const say = (key, text) => [assistant, { role: 'user', text, line: 2, key }];
  const session = (id, ...messages) => ({ id: id.repeat(64), messages: messages.flat() });
  const legacy = findCorrections([session('b', say('l:2', 'No, the tests.')), session('a', say('l:2', "Don't push."))], catalogue);
  assert.deepEqual([legacy.corrections, legacy.copies], [2, 0], 'migrated sessions share line keys');
  const hashed = findCorrections([session('b', say('h:ab', "Don't push.")), session('a', say('h:ab', "Don't push."))], catalogue);
  assert.deepEqual([hashed.corrections, hashed.copies], [2, 0]);
  const bare = findCorrections([session('b', say('u:', "Don't push.")), session('a', say('u:', "Don't push."))], catalogue);
  assert.deepEqual([bare.corrections, bare.copies], [2, 0], 'an empty UUID names nothing');
  const twice = findCorrections([session('b', say('u:9', "Don't push."), say('u:9', "Don't push."))], catalogue);
  assert.deepEqual([twice.corrections, twice.copies], [2, 0], 'a repeat inside one session is not a fork');
});
