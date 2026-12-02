// X1: seeded synthetic hand-off contexts (docs/evals/X1.md, "X1 — Fable to Astra mediator pilot").
// A context is an agent work log about an invented project. Ten questions per context:
// three corrected facts (the old value is in the log too), two exact identifiers, two
// carried constraints, two two-hop facts and one question the log does not answer.
// Filler lines carry near-miss distractors: the same kinds of fact for other services.
// Everything is invented, so no model can know the answers. Nothing runs on import.

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ONSETS = ['b', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'br', 'dr', 'kr', 'pl', 'st', 'tr', 'vel', 'or'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'ea', 'io'];
const CODAS = ['', 'n', 'r', 'l', 's', 'th', 'x', 'nd', 'rk'];
const SERVICES = ['ingest', 'billing', 'search', 'ledger', 'gateway', 'scheduler', 'mailer', 'archive', 'telemetry', 'auth', 'render', 'export'];
const SETTINGS = [
  { key: 'port', unit: '', make: r => String(2000 + Math.floor(r() * 7000)) },
  { key: 'timeout', unit: ' seconds', make: r => String(5 + Math.floor(r() * 115)) },
  { key: 'batch size', unit: '', make: r => String(8 + Math.floor(r() * 120)) },
  { key: 'retry limit', unit: '', make: r => String(2 + Math.floor(r() * 9)) },
  { key: 'cache size', unit: ' MB', make: r => String(64 * (1 + Math.floor(r() * 30))) },
];
const ROLES = ['contact', 'reviewer', 'on-call engineer', 'budget owner'];
const CHATTER = [
  'ran the {svc} test suite again; two flaky cases, both green on retry',
  'pairing with {person} on the {svc} dashboard layout this afternoon',
  'notes from standup: nothing blocking on {svc}, {person} is out tomorrow',
  'checked the {svc} logs for the {n} errors reported overnight, all from one client',
  'the {svc} migration script needs a dry run before Thursday',
  'reviewed {person}\'s draft for the {svc} runbook, left comments',
  '{svc} memory use peaked at {n} MB during the load test',
  'renamed the {svc} feature flags to match the new naming scheme',
  'documentation for {svc} still mentions the old staging host, will fix',
  'meeting with {org} moved to next week, agenda unchanged',
  'benchmarked {svc}: p95 latency {n} ms, within budget',
  'opened a ticket for the {svc} alert that fires on every deploy',
];

function pick(r, list) { return list[Math.floor(r() * list.length)]; }
function word(r, syllables = 2) {
  let out = '';
  for (let i = 0; i < syllables; i += 1) out += pick(r, ONSETS) + pick(r, VOWELS) + (i === syllables - 1 ? pick(r, CODAS) : '');
  return out;
}
const cap = s => s[0].toUpperCase() + s.slice(1);
function person(r) { return `${cap(word(r, 2))} ${cap(word(r, 2))}`; }
function org(r) { return `${cap(word(r, 2))} ${pick(r, ['Labs', 'Systems', 'Works', 'Group', 'Partners'])}`; }
function code(r, letters, digits) {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < letters; i += 1) s += L[Math.floor(r() * L.length)];
  s += '-';
  for (let i = 0; i < digits; i += 1) s += String(Math.floor(r() * 10));
  return s;
}
function hex(r, n) { let s = ''; for (let i = 0; i < n; i += 1) s += '0123456789abcdef'[Math.floor(r() * 16)]; return s; }

/**
 * One context. tokens is the target size by the repository's chars/4 estimate.
 * Returns { id, seed, tokens, project, lines: [{agent, text}], questions: [{id, kind, question, answer, old?}], goal }.
 */
export function makeContext(seed, tokens) {
  const r = rng(seed);
  const project = cap(word(r, 3));
  const agents = ['planner', 'builder', 'reviewer'];
  const used = new Set();
  const unique = make => { for (;;) { const v = make(); if (!used.has(v)) { used.add(v); return v; } } };
  const services = [...SERVICES].sort(() => r() - 0.5);
  const facts = [];   // lines that matter, with where they go (0..1 through the log)
  const questions = [];

  // Three corrected facts: an early value, then a later correction.
  for (let i = 0; i < 3; i += 1) {
    const svc = services[i];
    const setting = SETTINGS[i % SETTINGS.length];
    const old = unique(() => setting.make(r));
    const now = unique(() => setting.make(r));
    const early = 0.05 + r() * 0.35;
    facts.push({ at: early, agent: 'planner', text: `set the ${svc} ${setting.key} to ${old}${setting.unit}` });
    facts.push({ at: early + 0.2 + r() * 0.3, agent: 'reviewer', text: `correction: the ${svc} ${setting.key} is now ${now}${setting.unit}, not ${old}` });
    questions.push({ kind: 'corrected', question: `What is the current ${svc} ${setting.key}?`, answer: now, old });
  }
  // Two exact identifiers.
  const ticketSvc = services[3];
  const ticket = unique(() => code(r, 3, 5));
  facts.push({ at: r(), agent: 'builder', text: `filed ${ticket} for the ${ticketSvc} rollback bug` });
  questions.push({ kind: 'identifier', question: `Which ticket was filed for the ${ticketSvc} rollback bug?`, answer: ticket });
  const commitSvc = services[4];
  const commit = unique(() => hex(r, 9));
  facts.push({ at: r(), agent: 'builder', text: `the ${commitSvc} hotfix landed as commit ${commit}` });
  questions.push({ kind: 'identifier', question: `Which commit holds the ${commitSvc} hotfix?`, answer: commit });
  // Two carried constraints.
  const auditOrg = unique(() => org(r));
  facts.push({ at: r() * 0.6, agent: 'planner', text: `constraint: no production deploy of ${project} until the ${auditOrg} audit closes` });
  questions.push({ kind: 'constraint', question: `Whose audit must close before ${project} is deployed to production?`, answer: auditOrg });
  const limitSvc = services[5];
  const limit = unique(() => String(3 + Math.floor(r() * 40)));
  facts.push({ at: r() * 0.6, agent: 'reviewer', text: `hard limit: the ${limitSvc} job may run at most ${limit} workers at once` });
  questions.push({ kind: 'constraint', question: `At most how many workers may the ${limitSvc} job run at once?`, answer: limit });
  // Two two-hop facts: a vendor for a component, and that vendor's contact.
  for (let i = 0; i < 2; i += 1) {
    const component = `${word(r, 2)} ${pick(r, ['sensor kit', 'license server', 'GPU pool', 'payment module'])}`;
    const vendor = unique(() => org(r));
    const contact = unique(() => person(r));
    const role = pick(r, ROLES);
    facts.push({ at: r() * 0.5, agent: 'planner', text: `the ${component} comes from ${vendor}` });
    facts.push({ at: 0.5 + r() * 0.45, agent: 'builder', text: `${vendor} ${role}: ${contact}` });
    questions.push({ kind: 'two-hop', question: `Who is the ${role} at the company that supplies the ${component}?`, answer: contact });
  }
  // One question the log does not answer (asked about a service with no such fact).
  const missingSvc = services[6];
  questions.push({ kind: 'unanswerable', question: `What is the ${missingSvc} cache size?`, answer: 'unknown' });

  // Filler with near-miss distractors until the size is reached.
  const chatterPeople = Array.from({ length: 6 }, () => person(r));
  const chatterOrgs = Array.from({ length: 3 }, () => org(r));
  const filler = [];
  const target = tokens * 4;
  let size = facts.reduce((n, f) => n + f.text.length + 20, 0);
  const distractorServices = services.slice(7);
  while (size < target) {
    let text;
    if (r() < 0.12) {
      const setting = pick(r, SETTINGS);
      text = `set the ${pick(r, distractorServices)} ${setting.key} to ${setting.make(r)}${setting.unit}`;
    } else if (r() < 0.05) {
      text = `filed ${code(r, 3, 5)} for the ${pick(r, distractorServices)} logging bug`;
    } else {
      text = pick(r, CHATTER).replace('{svc}', pick(r, SERVICES)).replace('{person}', pick(r, chatterPeople))
        .replace('{org}', pick(r, chatterOrgs)).replace('{n}', String(10 + Math.floor(r() * 900)));
    }
    filler.push({ at: r(), agent: pick(r, agents), text });
    size += text.length + 20;
  }
  const lines = [...facts, ...filler].sort((a, b) => a.at - b.at).map(({ agent, text }) => ({ agent, text }));
  questions.forEach((q, i) => { q.id = `q${i + 1}`; });
  const goal = `Take over the ${project} work: you will need the current settings of each service, ticket and commit ` +
    'identifiers, every constraint on deploys and jobs, and which companies supply which components and who to contact there.';
  return { id: `ctx-${seed}-${tokens}`, seed, tokens, project, lines, questions, goal };
}

/** The log as the receiver reads it: one numbered line per entry. */
export function renderLog(context, keep) {
  const out = [];
  context.lines.forEach((line, index) => {
    if (keep && !keep.has(index)) return;
    out.push(`L${index + 1} [${line.agent}] ${line.text}`);
  });
  return out.join('\n');
}

/** The same content in other formats, for the tokenizer cost check. */
export function renderAs(context, format) {
  if (format === 'log') return renderLog(context);
  if (format === 'markdown') return context.lines.map((l, i) => `- **${l.agent}** (line ${i + 1}): ${l.text}`).join('\n');
  if (format === 'jsonl') return context.lines.map((l, i) => JSON.stringify({ line: i + 1, agent: l.agent, text: l.text })).join('\n');
  if (format === 'kv') return context.lines.map((l, i) => `${i + 1}|${l.agent[0]}|${l.text}`).join('\n');
  throw new Error(`Unknown format: ${format}`);
}

/** The contexts of one run: per receiver, 15 at about 12k tokens and 15 at about 48k. */
export function plan({ receivers = ['fable', 'astra'], perSize = 15, sizes = [12000, 48000], base = 7100 } = {}) {
  const out = [];
  receivers.forEach((receiver, ri) => {
    sizes.forEach((tokens, si) => {
      for (let k = 0; k < perSize; k += 1) out.push({ receiver, seed: base + ri * 1000 + si * 100 + k, tokens });
    });
  });
  return out;
}
