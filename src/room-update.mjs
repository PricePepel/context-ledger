// Card R3 (ADR-24): the room update format, its checks and its chains. Nothing here needs a
// ledger. Sequence numbers are positions in the room, from 1. Each position is linked to
// the one before it, so an update names, by its two chain heads, exactly which history it
// continues and where it ends. Errors are fixed sentences that never echo a value.
import { createHash } from 'node:crypto';
import { InputError } from './errors.mjs';
import { decisionProblem, eventHash } from './reviews.mjs';
import { canonicalJson } from './sign.mjs';

export const updateFormat = 'context-ledger-room-update';
export const maxUpdateBytes = 8 * 1024 * 1024;
/** A push stops adding entries once its update reaches this size, well under what a pull takes. */
export const batchBytes = 6 * 1024 * 1024;
/** And at these counts, which a pull also enforces. */
export const maxChoicesPerUpdate = 20_000;
export const maxReviewsPerUpdate = 5_000;
const maxAcks = 1_000;
/** The head of an empty chain. */
export const genesis = '0'.repeat(64);
const hashPattern = /^[a-f0-9]{64}$/u;
const originPattern = /^[a-f0-9]{32}$/u;
// One line of visible text, as reviewer names are.
const oneLine = /^[^\p{C}\p{Zl}\p{Zp}]{1,200}$/u;
export const notUpdate = 'This is not a version 1 Context Ledger room update.';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
/** The link of one choice after the link before it. */
export const choiceLink = (prev, entry) => sha256(canonicalJson({ prev, proposalId: entry.proposalId, party: entry.party, choice: entry.choice }));
/** The link of one review event, sent or withheld, after the link before it: only its event hash is needed. */
export const reviewLink = (prev, hash) => sha256(canonicalJson({ prev, hash }));

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value, required, optional = []) => isObject(value)
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key)) && required.every(key => Object.hasOwn(value, key));
const seqOk = value => Number.isSafeInteger(value) && value >= 0;
const isHash = value => typeof value === 'string' && hashPattern.test(value);
const cursorOk = value => exactKeys(value, ['choices', 'reviews']) && seqOk(value.choices) && seqOk(value.reviews);
const headsOk = value => exactKeys(value, ['choices', 'reviews'])
  && ['choices', 'reviews'].every(kind => exactKeys(value[kind], ['since', 'upTo']) && isHash(value[kind].since) && isHash(value[kind].upTo));

function choiceOk(entry) {
  return exactKeys(entry, ['seq', 'proposalId', 'party', 'choice']) && seqOk(entry.seq) && isHash(entry.proposalId)
    && typeof entry.party === 'string' && (entry.choice === 'confirm' || entry.choice === 'reject');
}

function reviewOk(event) {
  if (!exactKeys(event, ['seq', 'prev', 'hash', 'sessionId', 'party', 'nodeId', 'nodeSha256', 'decision', 'reviewer', 'decidedAt'], ['label'])) return false;
  if (!seqOk(event.seq) || ![event.prev, event.hash, event.sessionId, event.nodeSha256].every(isHash)) return false;
  if (![event.party, event.nodeId, event.decidedAt].every(value => typeof value === 'string' && oneLine.test(value))) return false;
  // The event hash does not cover its position in the room.
  return decisionProblem(event.decision, event.reviewer, event.label) === null && event.hash === eventHash(event);
}

/**
 * Every position an update covers with its link, in order: { choices: [[seq, link]],
 * reviews: [[seq, link, hash]] }. Call it on a checked update.
 */
export function linksOf(update) {
  let link = update.heads.choices.since;
  const choices = update.choices.map(entry => [entry.seq, (link = choiceLink(link, entry))]);
  link = update.heads.reviews.since;
  const reviews = [...update.reviews, ...update.withheld].sort((x, y) => x.seq - y.seq)
    .map(entry => [entry.seq, (link = reviewLink(link, entry.hash)), entry.hash]);
  return { choices, reviews };
}

/**
 * A checked update from a parsed JSON value, or an InputError. Checked here: the shape;
 * that the sender sent only its own party's choices; each review event's own hash and
 * fields; that the entries cover every position from since to upTo once (a withheld
 * review event as its hash alone); and that they link the two chain heads.
 */
export function checkRoomUpdate(value) {
  const keys = ['format', 'version', 'origin', 'roomId', 'graphs', 'party', 'complete', 'since', 'upTo', 'heads', 'choices', 'reviews', 'withheld', 'acks'];
  if (!exactKeys(value, keys) || value.format !== updateFormat || value.version !== 1) throw new InputError(notUpdate);
  const { origin, roomId, graphs, party, complete, since, upTo, heads, choices, reviews, withheld, acks } = value;
  if (typeof origin !== 'string' || !originPattern.test(origin) || !isHash(roomId) || typeof complete !== 'boolean') throw new InputError(notUpdate);
  if (!Array.isArray(graphs) || graphs.length !== 2 || !graphs.every(isHash) || !(graphs[0] < graphs[1])) throw new InputError(notUpdate);
  if (typeof party !== 'string' || !oneLine.test(party) || !cursorOk(since) || !cursorOk(upTo) || !headsOk(heads)) throw new InputError(notUpdate);
  if (since.choices > upTo.choices || since.reviews > upTo.reviews) throw new InputError(notUpdate);
  for (const [list, most] of [[choices, maxChoicesPerUpdate], [reviews, maxReviewsPerUpdate], [withheld, maxReviewsPerUpdate], [acks, maxAcks]]) {
    if (!Array.isArray(list) || list.length > most) throw new InputError(notUpdate);
  }
  if (reviews.length + withheld.length > maxReviewsPerUpdate || !choices.every(choiceOk)) throw new InputError(notUpdate);
  if (choices.some(entry => entry.party !== party)) throw new InputError('A room update may carry only its sender\'s own party\'s choices.');
  if (!reviews.every(reviewOk)) throw new InputError('A review event in this update does not check: its hash, decision, reviewer or label is wrong.');
  if (!withheld.every(entry => exactKeys(entry, ['seq', 'hash']) && seqOk(entry.seq) && isHash(entry.hash))) throw new InputError(notUpdate);
  // Every position once, with no hole: a choice is never withheld, and a review event is
  // sent or stands as its hash.
  const covers = (list, kind) => list.length === upTo[kind] - since[kind] && list.every((entry, index) => entry.seq === since[kind] + 1 + index);
  const events = [...reviews, ...withheld].sort((x, y) => x.seq - y.seq);
  if (!covers(choices, 'choices') || !covers(events, 'reviews')) throw new InputError(notUpdate);
  if (new Set(events.map(entry => entry.hash)).size !== events.length) throw new InputError(notUpdate);
  if (since.choices === 0 && heads.choices.since !== genesis) throw new InputError(notUpdate);
  if (since.reviews === 0 && heads.reviews.since !== genesis) throw new InputError(notUpdate);
  const links = linksOf(value);
  const last = (list, kind) => (list.length > 0 ? list.at(-1)[1] : heads[kind].since);
  if (last(links.choices, 'choices') !== heads.choices.upTo || last(links.reviews, 'reviews') !== heads.reviews.upTo) throw new InputError(notUpdate);
  const ackOrigins = new Set();
  for (const ack of acks) {
    if (!exactKeys(ack, ['origin', 'choices', 'reviews']) || typeof ack.origin !== 'string' || !originPattern.test(ack.origin)) throw new InputError(notUpdate);
    if (!seqOk(ack.choices) || !seqOk(ack.reviews) || ackOrigins.has(ack.origin)) throw new InputError(notUpdate);
    ackOrigins.add(ack.origin);
  }
  return value;
}

/** A checked update from the bytes of an update file. */
export function parseRoomUpdate(bytes) {
  if (bytes.length > maxUpdateBytes) throw new InputError('A room update is at most 8 MiB.');
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new InputError(notUpdate);
  }
  return checkRoomUpdate(value);
}
