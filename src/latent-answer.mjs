// The latent team's answer as the ledger prints it: one visible line, and (card W2) redacted
// again with the shared scanner. Moved here from src/latent.mjs unchanged (card H18).
import { canonicalRanges, findSecrets } from './secrets.mjs';

// ZWNJ and ZWJ are the only format characters a label may keep (emoji and some scripts).
const keptFormat = new Set([0x200c, 0x200d]);
export const hiddenOrBreaking = text => [...text].some(character => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(character)
  || (/\p{Cf}/u.test(character) && !keptFormat.has(character.codePointAt(0))));

// The answer is model prose. Keep it, but on one line, so it can never imitate the
// validated findings or footer that agents read after it.
export const oneLine = text => [...text.slice(0, 4000)]
  .map(character => (hiddenOrBreaking(character) ? ' ' : character)).join('').replace(/\s+/gu, ' ').trim();

/**
 * W2: an answer not cleared for sensitive data, as printed. The one-line form can make a
 * credential the runtime's scan could not see (an invisible character between a name and
 * its value becomes a space), so the printed answer is scanned again with the shared
 * scanner. Every copy of each value found, and of each declared value, is redacted in any
 * spelling the canonical forms match (escaped, spaced or invisibly split), and the result
 * is checked again before it leaves: null when a finding or a known value survives.
 */
/**
 * The text that replaces a redacted range: [REDACTED kind] unless that holds one of the
 * values in any canonical form (a found value ACT is inside REDACTED), else a stand-in the
 * scanner also reads as none. runtime/latent_team/gateway.py chooses the same.
 */
function redactionMarker(kind, values) {
  return [`[REDACTED ${kind}]`, '***', '###', '---'].find(marker => !canonicalRanges(marker, values).length) ?? '***';
}

export function redactedAnswer(text, declared) {
  const findings = findSecrets(text, { values: true });
  const known = new Set();
  const add = value => {
    for (const form of [value, oneLine(value)]) if (form.trim()) known.add(form);
  };
  declared.forEach(add);
  for (const finding of findings) {
    add(text.slice(finding.start, finding.end));
    finding.values.forEach(add);
  }
  const ranges = [...findings.map(({ start, end }) => [start, end]), ...canonicalRanges(text, [...known])]
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of ranges) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  let out = '';
  let at = 0;
  for (const [start, end] of merged) {
    const kind = findings.find(finding => start <= finding.start && finding.end <= end)?.kind ?? 'secret';
    out += text.slice(at, start) + redactionMarker(kind, [...known]);
    at = end;
  }
  out += text.slice(at);
  return findSecrets(out).length || canonicalRanges(out, [...known]).length ? null : out;
}
