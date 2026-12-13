// Card H20f: the signing, verifying and redaction commands (`handoff --sign`, `verify`,
// `reviews verify`, `redact`), moved from cli.mjs without edits apart from the import lines
// and the export keyword. Signing reads the session through the one read-only store helper.
import { handoffMarkdown } from '../../handoff.mjs';
import { redactSession } from '../../redact-session.mjs';
import { buildBundle, ledgerDatabasePath, loadSigningKey, signingKeyPath, verifyBundle, writeBundle } from '../../sign.mjs';
import { inlineText, terminalJson, terminalLabel } from '../../text.mjs';
import { openCurrentStore } from '../common.mjs';

// Card P4d: version 1 and 2 bundles were signed before redaction; both verify commands say so.
const unredactedWarning = 'Warning: this bundle was signed before hand-offs were redacted. ' +
  'Its hand-off was not checked for secrets; read it with care before you pass it on.';

export async function verifyCommand(dir, fingerprint) {
  const { problems, files, createdAt, session, fingerprint: signer, reviews, redaction, version } = await verifyBundle(dir, { fingerprint });
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    throw new Error('Verification failed.');
  }
  const listed = files.map(({ name, bytes }) => name + ' (' + bytes + ' bytes)').join(', ');
  // Card P3b: version 2 and later say what the review chain was when it was signed.
  const chain = reviews
    ? `Review chain at signing: ${reviews.events} ${reviews.events === 1 ? 'event' : 'events'}, head ${reviews.head}`
    : 'Review chain at signing: not recorded (a version 1 bundle)';
  // Card P4d: version 3 says what was redacted. The scanner name passed an exact check.
  const redacted = redaction === null ? `not recorded (a version ${version} bundle)`
    : `${redaction.findings} ${redaction.findings === 1 ? 'replacement' : 'replacements'}, by ${redaction.scanner}`;
  console.log('Verified: ' + listed + '.\nSession: ' + session + '\nSigned: ' + createdAt +
    '\nKey fingerprint: ' + signer + '\n' + chain + '\nRedaction: ' + redacted);
  if (redaction === null) console.error(unredactedWarning);
  if (fingerprint === undefined) {
    console.error('Warning: the key was not checked. Ask the sender for the key fingerprint ' +
      'and run verify again with --fingerprint.');
  }
}

/** Card P3b review: the review chain, read on the one read-only connection that checks the schema. */
async function readReviewChain(databasePath, trustedHead) {
  const store = await openCurrentStore(databasePath, 'verify');
  try {
    return store.verifyReviews(trustedHead);
  } catch {
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
}

async function readLedgerSession(databasePath, sessionId) {
  const store = await openCurrentStore(databasePath, 'sign');
  try {
    let session;
    let reviews;
    try {
      session = store.get(sessionId);
      reviews = store.verifyReviews();
    } catch {
      throw new Error('Cannot read the ledger database.');
    }
    if (session?.id !== sessionId) throw new Error('Session not found.');
    // Card P3b: a signed head vouches for the chain, so a broken one is never signed.
    if (reviews.brokenAt !== undefined) {
      throw new Error(`Review chain broken at event ${reviews.brokenAt}: run reviews verify, and sign once the ledger is repaired.`);
    }
    return { session, reviews: { events: reviews.events, head: reviews.head } };
  } finally {
    store.close();
  }
}

// Card P3: recompute the chain of review events. A broken chain is an error, and its
// first bad event is named by number only, never by what it says.
export async function reviewsVerifyCommand(trustedHead, bundleDir, fingerprint) {
  let signed;
  if (bundleDir !== undefined) {
    const bundle = await verifyBundle(bundleDir, { fingerprint });
    if (bundle.problems.length > 0) {
      for (const problem of bundle.problems) console.error(problem);
      throw new Error('The signed hand-off did not verify, so its review head is not trusted.');
    }
    // Card P4d review: an audit of a version 1 or 2 bundle also hears that its hand-off was
    // not redacted, before a version 1 bundle is refused for having no review head.
    if (bundle.redaction === null) console.error(unredactedWarning);
    if (!bundle.reviews) throw new Error('This signed hand-off is version 1 and records no review head.');
    signed = bundle.reviews;
    trustedHead = signed.head;
  }
  const result = await readReviewChain(ledgerDatabasePath(), trustedHead);
  if (result.brokenAt !== undefined) {
    throw new Error(`Review chain broken at event ${result.brokenAt}: it does not match the events before it.`);
  }
  if (trustedHead !== undefined && result.trustedAt === null) {
    throw new Error('The trusted head is not in this review chain: events up to it were removed or rewritten.');
  }
  // A signed head also fixes how many events led to it.
  if (signed !== undefined && result.trustedAt !== signed.events) {
    throw new Error(`The signed head is event ${signed.events} of its chain, but event ${result.trustedAt} here.`);
  }
  const count = `${result.events} ${result.events === 1 ? 'event' : 'events'}`;
  if (trustedHead === undefined) {
    console.log(`Review chain verified: ${count}.\nHead: ${result.head}`);
    // A chain cut short at its end still checks; only a head kept from earlier can show that.
    console.error('Note: events removed from the end would not show. Keep this head and run again with --head to check.');
    return;
  }
  if (signed !== undefined && fingerprint === undefined) {
    console.error('Warning: the key was not checked. Ask the sender for the key fingerprint and run again with --fingerprint.');
  }
  const since = result.events - result.trustedAt;
  console.log(`Review chain verified: ${count}, with the trusted head at event ${result.trustedAt} (${since} added since).\nHead: ${result.head}`);
}

export async function signCommand(sessionId, signDir) {
  // Load the key first, so a missing key fails before anything is read or written.
  const privateKey = await loadSigningKey(signingKeyPath());
  const { session, reviews } = await readLedgerSession(ledgerDatabasePath(), sessionId);
  // Card P4d: what is signed is always the redacted hand-off; there is no way to opt out.
  const { session: redacted, findings } = redactSession(session);
  const bundle = buildBundle({
    sessionId, markdown: handoffMarkdown(redacted) + '\n', findings: findings.length, privateKey, reviews,
  });
  await writeBundle(signDir, bundle);
  console.log('Signed hand-off written to ' + terminalLabel(signDir) + '\n' + redactionLine(findings, sessionId) +
    '\nKey fingerprint: ' + bundle.fingerprint);
}

/** The sender's summary of what signing redacted: counts only, never a value or preview. */
function redactionLine(findings, sessionId) {
  if (findings.length === 0) {
    return 'Redacted: nothing; the secret checks found no value. They cannot find every secret, so read handoff.md before you send it.';
  }
  // Counted by transcript line (one message each), with the source name named apart.
  const lines = new Set(findings.filter(finding => finding.line !== null).map(finding => finding.line)).size;
  const source = findings.some(finding => finding.line === null);
  const where = [lines ? `${lines} transcript ${lines === 1 ? 'line' : 'lines'}` : '', source ? 'the source name' : '']
    .filter(Boolean).join(' and ');
  // A marker can cover several values that sat together, so the count is of replacements.
  return `Redacted: ${findings.length} ${findings.length === 1 ? 'replacement' : 'replacements'} in ${where}, ` +
    'each a [REDACTED <kind>] marker. ' +
    `Run npm run ledger -- redact ${sessionId} to see where. Read handoff.md before you send it.`;
}

// The hand-off renderer keeps ZWNJ, ZWJ and tabs; the redaction view escapes every format
// character and tab too, so nothing in it can be hidden or misaligned.
const strict = text => text.replace(/[\p{Cf}\t]/gu, character => Array.from({ length: character.length },
  (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''));

/** A session as the server returns it, checked before anything is scanned or printed. */
export function sessionShape(data, id) {
  const session = data?.session;
  // Provider and role are printed as they are, so only the values the store writes pass.
  const ok = session && typeof session === 'object' && session.id === id && typeof session.source === 'string'
    && (session.provider === 'claude' || session.provider === 'codex') && Array.isArray(session.messages)
    && session.messages.every(message => message && typeof message.text === 'string'
      && ['user', 'assistant', 'agent'].includes(message.role)
      && (message.role !== 'agent' || (typeof message.author === 'string' && typeof message.recipient === 'string'))
      && Number.isSafeInteger(message.line) && message.line >= 1);
  if (!ok) throw new Error('Context Ledger returned an unexpected session response.');
  return session;
}

/** Card P4b: the redaction report, the findings as JSON, or the redacted hand-off. */
export function redactionOutput(session, format) {
  const { session: redacted, findings } = redactSession(session);
  if (format === 'text') return strict(handoffMarkdown(redacted));
  const lines = new Set(findings.map(finding => finding.line ?? 'source')).size;
  if (format === 'json') return terminalJson({ sessionId: session.id, count: findings.length, lines, findings });
  const rows = findings.map(finding => `${finding.line === null ? 'source name' : `line ${finding.line}`}  ${finding.kind}  ${finding.length} characters  ${strict(inlineText(finding.preview))}`);
  const total = findings.length
    ? `${findings.length} possible ${findings.length === 1 ? 'secret' : 'secrets'} in ${lines} ${lines === 1 ? 'line' : 'lines'}. Values are not shown; use --text for the redacted hand-off.`
    : 'No findings from the checks below.';
  // Say what is checked (P4b key formats, P4c line tails), so a clean report is not read as "no secrets".
  return [...rows, total, 'Checked: known key formats, and the rest of the same line after an Authorization: Bearer header or a secret-like name followed by : or = (such as password=), unless the whole value is a placeholder. A value that continues onto the next line, and other free-text secrets, are not found.'].join('\n');
}
