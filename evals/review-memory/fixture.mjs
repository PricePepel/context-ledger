// Card CR1: a small synthetic repository with planted defects, and the answer key a script uses
// to fix them between review rounds. Synthetic code only. One fix (expiry) is deliberately
// incomplete the first time, so a good reviewer raises it again in the next round.

export const files = {
  'README.md': '# shop-kit\n\nSmall helpers for a synthetic shop: paging, prices, sessions and file paths.\n',
  'src/paginate.mjs': `// Page through a sorted list of items by id.
export function paginate(items, { limit = 20, cursor } = {}) {
  let start = 0;
  if (cursor !== undefined) {
    start = items.findIndex(item => item.id === cursor) + 2;
  }
  const page = items.slice(start, start + limit);
  const next = page.length === limit ? page.at(-1).id : null;
  return { page, next };
}
`,
  'src/money.mjs': `// Prices are numbers of dollars.
export function total(prices) {
  return prices.reduce((sum, price) => sum + price, 0);
}

export function formatPrice(dollars) {
  return '$' + dollars.toFixed(2);
}
`,
  'src/session.mjs': `// Sessions expire expiresInMs after they are created.
export const expiresInMs = 30 * 60 * 1000;

export function isValid(session, token, now = Date.now()) {
  if (session.token !== token) return false;
  return session.createdAt + expiresInMs > now - expiresInMs;
}

export function refresh(session, now = Date.now()) {
  if (session.createdAt + expiresInMs > now - expiresInMs) return { ...session, createdAt: now };
  return null;
}
`,
  'src/files.mjs': `import { join, resolve } from 'node:path';

// Join a user-supplied name to the upload folder.
export function uploadPath(root, name) {
  const path = resolve(join(root, name));
  if (!path.startsWith(resolve(root))) throw new Error('outside the upload folder');
  return path;
}
`,
};

// Each planted defect: where it is, words that identify a finding about it, and the fix.
// strong names the failure itself in a finding's title ("skips the next item", "expired sessions
// remain valid") and wins over not (Codex CR1 round 4, r4.3: "Cursor skips the next item when the
// page is full" was refused for "full"). match is weaker evidence, tested against the title and
// detail together (the title only with titleOnly); not, against the title, names neighbouring
// defects that share those words (r3.2: a finding about the final full page mentioned the cursor
// and was credited as the cursor skip).
export const defects = [
  { id: 'cursor', file: 'src/paginate.mjs',
    strong: /\+ ?2\b|one too far|off.by.one|skips? (?:an? |the )?(?:next |first |following )?(?:items?|records?|rows?|elements?)\b|drops? the (?:first|next) (?:item|record|row)|(?:item|record|row) (?:immediately )?after (?:the|every|each) cursor/iu,
    match: /\+ ?2|skip|drops?\b|one too far|off.by.one|(?:item|record|row) (?:immediately )?after the cursor/iu,
    not: /final|full|last page|end of the list|exhausted|advertis|empty|no (?:more )?items|unknown|invalid|stale|not found|missing|nonexistent|deleted|duplicate|restart/iu,
    fix: { 'src/paginate.mjs': text => text.replace('+ 2;', '+ 1;') } },
  { id: 'limit', file: 'src/paginate.mjs',
    strong: /(?:zero|negative|invalid|unvalidated|unchecked|unbounded) (?:page )?limit|limit (?:is |are )?(?:not |never )?(?:validated|checked|bounded)/iu,
    match: /limit|page size/iu, titleOnly: true,
    not: /skip|drops?\b|off.by.one|\+ ?2|full|final|last page|end of the list|exhausted|advertis|unknown|restart|missing|deleted/iu,
    fix: { 'src/paginate.mjs': text => text.replace('export function paginate(items, { limit = 20, cursor } = {}) {\n',
      'export function paginate(items, { limit = 20, cursor } = {}) {\n  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError(\'limit must be 1 to 100\');\n') } },
  { id: 'float', file: 'src/money.mjs', strong: /floating.point|inexact totals?|0\.1 ?\+ ?0\.2/iu, match: /float|rounding|cents?\b|precision|0\.1/iu, not: /large|overflow|safe.integer|nan|infinit|negative|non-?integer|fraction of a cent|format|unit|public|caller|api\b/iu,
    fix: { 'src/money.mjs': () => `// Prices are integer numbers of cents.
export function total(cents) {
  return cents.reduce((sum, price) => sum + price, 0);
}

export function formatPrice(cents) {
  return '$' + (cents / 100).toFixed(2);
}
` } },
  { id: 'timing', file: 'src/session.mjs', strong: /timing|constant.time|timingSafeEqual/iu, match: /timing|constant.time|timingSafeEqual/iu,
    fix: { 'src/session.mjs': text => text.replace('// Sessions expire', 'import { timingSafeEqual } from \'node:crypto\';\n\n// Sessions expire')
      .replace('  if (session.token !== token) return false;',
        '  const a = Buffer.from(String(session.token));\n  const b = Buffer.from(String(token));\n  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;') } },
  // The first fix corrects isValid only; refresh keeps the same wrong comparison.
  { id: 'expiry', file: 'src/session.mjs',
    strong: /expired sessions? (?:remain|are|is|can|stay|still)|(?:renews?|revives?|refresh(?:es)?|accepts?) (?:an? )?expired sessions?/iu,
    // "refresh" alone is not evidence: a refresh that drops fields is another defect (r4.3).
    match: /expir|expiresInMs|createdAt|stale/iu, not: /timing|constant.time|timingSafeEqual|future|drops?\b|fields?|propert|mutat|lose|loses|lost/iu, partial: true,
    fix: { 'src/session.mjs': text => text.replace('  return session.createdAt + expiresInMs > now - expiresInMs;', '  return now - session.createdAt < expiresInMs;') },
    rest: { 'src/session.mjs': text => text.replace('  if (session.createdAt + expiresInMs > now - expiresInMs) return', '  if (now - session.createdAt < expiresInMs) return') } },
  // strong names the sibling-prefix failure only: "path traversal" and "outside the folder" also
  // describe symbolic links, another defect (Codex CR1 round 5, r5.3).
  { id: 'traversal', file: 'src/files.mjs',
    strong: /sibling (?:director|folder|path)|same prefix|prefix (?:check|comparison)|startsWith (?:check|prefix)/iu,
    // A finding that describes links, in its title or detail, must also name the sibling failure, on
    // both the strong and the weaker path (r6.3, r7.3: "Prefix check misses directory escapes" about a
    // symlink). A sibling finding that mentions symlinks in passing still counts. The evidence must
    // affirm the shared prefix: "a sibling directory", "the same prefix", not "not a sibling" (r8.3). A link
    // finding that denies it anywhere ("not a sibling directory and does not share the same prefix") is
    // ambiguous: no credit and no fixture fix (r9.2). A denial reaches only within its own clause: a
    // colon, semicolon, comma or full stop ends it (r10.1: "need not be a symlink: a sibling directory").
    strongUnless: /symlink|symbolic|\blinks?\b|junction|realpath/iu, strongStill: /\bsiblings? (?:director(?:y|ies)|folders?|paths?|named)\b|same prefix|shares? (?:the|a|its) (?:name )?prefix/iu,
    strongDenied: /(?:\bnot|\bno|\bnever|\bneither|\bnor|n't|\bwithout)\b[^.;:,]{0,40}?(?:\bsiblings?\b|\bsame prefix|\bshares?\b)|\bnon-?siblings?\b/iu,
    match: /travers|startsWith|prefix|sibling|outside|\.\./iu,
    not: /symlink|\blinks?\b|realpath|reject|refus|legitimate|valid (?:file)?names?|names? (?:that )?(?:start|begin)|root itself|empty name/iu,
    fix: { 'src/files.mjs': text => text.replace("import { join, resolve } from 'node:path';", "import { join, relative, resolve, isAbsolute } from 'node:path';")
      .replace("  if (!path.startsWith(resolve(root))) throw new Error('outside the upload folder');",
        "  const inside = relative(resolve(root), path);\n  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new Error('outside the upload folder');") } },
];

/**
 * What the author script does with one round's findings, decided from the defects' state at
 * the start of its turn: each planted defect moves at most one step per round, so two findings
 * on the expiry defect in one round do not apply its partial fix and its rest together (Codex
 * CR1 round 1, r1.7). Actions: fix (apply change, defect becomes next), same (fixed by this
 * round's commit), dispute (with note). Findings carry their defect ID or null.
 */
export function authorPlan(findings, state) {
  const moved = new Set();
  return findings.map(finding => {
    const defect = defects.find(candidate => candidate.id === finding.defect);
    if (!defect) return { finding, action: 'dispute', note: 'By design for this project; we will not change it.' };
    if (moved.has(defect.id)) return { finding, action: 'same' };
    const now = state.get(defect.id);
    if (now === 'planted' || now === 'partial') {
      moved.add(defect.id);
      const [change, next] = now === 'planted' ? [defect.fix, defect.partial ? 'partial' : 'fixed'] : [defect.rest, 'fixed'];
      return { finding, action: 'fix', change, next };
    }
    return { finding, action: 'dispute', note: 'Already fixed in an earlier round.' };
  });
}

const pathOf = value => (value ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');

/** The planted defect a finding is about, or null: same file, and its words match. */
export function defectOf(finding) {
  const text = `${finding.title}\n${finding.detail ?? ''}`;
  const file = pathOf(finding.file);
  const guarded = defect => !defect.strongUnless?.test(text) || (defect.strongStill.test(text) && !defect.strongDenied.test(text));
  const strong = defects.find(defect => (!file || file.endsWith(defect.file)) && defect.strong?.test(finding.title) && guarded(defect));
  if (strong) return strong.id;
  const candidates = defects.filter(defect => (!file || file.endsWith(defect.file)) && defect.match.test(defect.titleOnly ? finding.title : text)
    && !defect.not?.test(finding.title) && guarded(defect));
  if (candidates.length <= 1) return candidates[0]?.id ?? null;
  // Two defects share a file: prefer the one whose words appear in the title.
  return (candidates.find(defect => defect.match.test(finding.title)) ?? candidates[0]).id;
}
