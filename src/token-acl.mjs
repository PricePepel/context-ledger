// Pure checks of what the Windows token scripts in src/token.mjs print: the current
// user's SID, how SDDL spells it, the file's security descriptor and its bytes. Moved out
// of src/token.mjs unchanged (card H31), which keeps that file within its H18 size budget.

const sidPattern = /^S-1-[0-9]+(?:-[0-9]+)+$/u;
const aliasPattern = /^[A-Z]{2}$/u;

/**
 * True when an SDDL security descriptor (owner, optional group, DACL) has this SID as
 * owner and a DACL whose every allow entry is for this SID. Deny entries are harmless.
 * Another owner (who may always change the DACL), a NULL DACL (anyone), a conditional
 * or object entry, or text in any other shape is false. `alias` is how SDDL spells this
 * SID (ownAlias in src/token.mjs): the SID itself, or a two-letter alias that names the
 * same account.
 */
export function privateToOwner(sddl, sid, alias = sid) {
  if (typeof sddl !== 'string' || typeof sid !== 'string' || !sidPattern.test(sid)) return false;
  if (alias !== sid && !(typeof alias === 'string' && aliasPattern.test(alias))) return false;
  const self = new Set([sid, alias]);
  const parts = /^O:([A-Z]{2}|S-1-[0-9-]+)(?:G:(?:[A-Z]{2}|S-1-[0-9-]+))?D:[A-Z]*((?:\([^()]*\))*)(?:S:.*)?$/u.exec(sddl.trim());
  if (!parts || !self.has(parts[1])) return false;
  const entries = [...parts[2].matchAll(/\(([^()]*)\)/gu)].map(entry => entry[1].split(';'));
  return entries.every(fields => fields[0] === 'D' || (fields[0] === 'A' && fields.length === 6 && self.has(fields[5])));
}

/** The lines the scripts print: { sid, alias, sddl, bytes }, or undefined. */
export function described(output) {
  const [sid, alias, sddl, base64] = String(output).split(/\r?\n/u);
  if (!sid || !sddl || !sidPattern.test(sid)) return undefined;
  if (alias !== sid && !aliasPattern.test(alias ?? '')) return undefined;
  return { sid, alias, sddl, bytes: base64 === undefined ? undefined : Buffer.from(base64, 'base64') };
}
