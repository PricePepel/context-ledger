// X1 v2: hand-off contexts whose checks need state, not keyword lookup
// (docs/evals.md, "X1 v2: the hand-off data set").
//
// A context is an agent's work log over five days on an invented project. The receiver
// takes over and must prepare the production release; the questions are its release
// checklist, answered as typed JSON. Design rules, from v1's saturation and an independent
// review of the v2 draft:
//   - Every fact family is also written for decoy entities with the same templates, so the
//     wording of a line does not reveal that it is graded.
//   - Late recap lines restate old values in the past tense, and proposals are made that are
//     never adopted, so "the last number mentioned" is not the answer.
//   - Every question has a paraphrased form (services named by role, other verbs) and a
//     lexical twin in the log's own words.
//   - Yes/no checks come in mirror pairs (one true, one false), scored jointly.
//   - Answers come from the event model that wrote the log (the generator is the solver).
// Everything is invented. Nothing runs on import.
import { rng } from './items.mjs';

const ONSETS = ['b', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'br', 'dr', 'kr', 'pl', 'st', 'tr', 'vel', 'or'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'ea', 'io'];
const CODAS = ['', 'n', 'r', 'l', 's', 'th', 'x', 'nd', 'rk'];
const pick = (r, list) => list[Math.floor(r() * list.length)];
const cap = s => s[0].toUpperCase() + s.slice(1);
const shuffle = (r, list) => list.map(x => [r(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
function word(r, syllables = 2) {
  let out = '';
  for (let i = 0; i < syllables; i += 1) out += pick(r, ONSETS) + pick(r, VOWELS) + (i === syllables - 1 ? pick(r, CODAS) : '');
  return out;
}

// Services and the roles the checklist calls them by.
export const SERVICES = {
  billing: 'the invoicing service', search: 'the query service', ingest: 'the intake service',
  ledger: 'the bookkeeping service', gateway: 'the front-door proxy', scheduler: 'the job planner',
  mailer: 'the notification sender', archive: 'the cold-storage service', telemetry: 'the metrics pipeline',
  auth: 'the sign-in service', render: 'the page builder', exporter: 'the nightly data dump',
  payments: 'the card-processing service', profile: 'the account-settings service',
};
const SETTINGS = {
  port: { label: 'port', para: 'port', make: r => String(2000 + Math.floor(r() * 7000)) },
  timeout: { label: 'timeout', para: 'time limit in seconds', make: r => String(5 + Math.floor(r() * 115)) },
  cache: { label: 'cache size', para: 'memory cache in MB', make: r => String(64 * (1 + Math.floor(r() * 30))) },
  batch: { label: 'batch size', para: 'number of records per batch', make: r => String(8 + Math.floor(r() * 120)) },
  rate: { label: 'rate limit', para: 'request ceiling per minute', make: r => String(50 * (1 + Math.floor(r() * 40))) },
};
const SET_VERBS = ['set', 'changed', 'bumped', 'moved', 'switched'];
const BUGS = [
  ['renewal customers got billed twice', 'the double-charge issue'],
  ['search returned empty pages after the nightly reindex', 'the blank-results bug'],
  ['sign-in tokens expired after five minutes', 'the early-logout problem'],
  ['exports dropped rows whose names contain emoji', 'the missing-lines-in-the-dump bug'],
  ['the scheduler fired the same job twice at midnight', 'the duplicate midnight run'],
  ['mail went out with the wrong reply-to address', 'the misaddressed notifications'],
  ['archive restores stalled at ninety percent', 'the stuck-restore problem'],
  ['the proxy leaked connections under load', 'the connection-exhaustion bug'],
  ['profile pictures rotated sideways on upload', 'the tilted-avatar glitch'],
  ['card refunds posted on the wrong day', 'the refund-date mix-up'],
];
const OPTIONS = [['Postgres', 'Mongo'], ['Kafka', 'RabbitMQ'], ['gRPC', 'REST'], ['Redis', 'Memcached'], ['S3', 'local disk'], ['Envoy', 'Nginx']];
const COMPONENTS = ['license server', 'GPU pool', 'payment module', 'sensor kit', 'translation engine', 'SMS relay', 'font service'];
const CONTACT_ROLES = ['account manager', 'support lead', 'sales engineer'];
const REGIONS = ['eu-west', 'us-east', 'ap-south', 'eu-north', 'us-west'];
const CHATTER = [
  'ran the {svc} test suite again; two flaky cases, both green on retry',
  'pairing with {person} on the {svc} dashboard layout this afternoon',
  'standup: nothing blocking on {svc}, {person} is out tomorrow',
  'looked at the {svc} logs for the {n} errors reported overnight, all from one client',
  'the {svc} migration script needs a dry run before Thursday',
  'reviewed {person}\'s draft of the {svc} runbook, left comments',
  '{svc} memory use peaked at {n} MB during the load test',
  'renamed the {svc} feature flags to match the new naming scheme',
  'the {svc} docs still mention the old staging host, will fix',
  'call with {org} moved to next week, agenda unchanged',
  'benchmarked {svc}: p95 latency {n} ms, within budget',
  'opened a discussion about the {svc} alert that fires on every deploy',
  'lunch order for the offsite is in, {person} handles the receipts',
  'cleaned up stale branches in the {svc} repository',
];

function person(r) { return `${cap(word(r, 2))} ${cap(word(r, 2))}`; }
function org(r) { return `${cap(word(r, 2))} ${pick(r, ['Labs', 'Systems', 'Works', 'Group', 'Partners'])}`; }
function ticket(r) {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return `${L[Math.floor(r() * 24)]}${L[Math.floor(r() * 24)]}${L[Math.floor(r() * 24)]}-${String(10000 + Math.floor(r() * 89999))}`;
}

/**
 * One context. tokens: target size by chars/4.
 * Returns { id, seed, tokens, project, task, lines: [{day, time, agent, text}],
 *           questions: [{id, kind, question, lexical, format, grade, pair?}] }.
 * format tells the receiver what to write; grade is what grade2.mjs checks.
 */
export function makeContext2(seed, tokens) {
  const r = rng(seed);
  const project = cap(word(r, 3));
  const services = shuffle(r, Object.keys(SERVICES));
  const taken = new Set();
  const fresh = make => { for (let k = 0; k < 5000; k += 1) { const v = make(); if (!taken.has(v)) { taken.add(v); return v; } } throw new Error('no fresh value'); };
  const events = [];
  const say = (t, agent, text) => events.push({ t: Math.max(0, Math.min(0.999, t)), agent, text });
  const questions = [];
  const ask = (q) => questions.push(q);
  const role = svc => SERVICES[svc];
  let next = 0;
  const svc = () => services[next++];   // each family takes its own services

  services.forEach((s, i) => say(0.001 + i * 0.001, 'planner', `note: ${s} is ${role(s)}`));

  // Latest production value: revisions, one revert, a staging decoy, a late recap of an old
  // value, and a proposal that is never adopted.
  function latest(s, settingKey, target) {
    const setting = SETTINGS[settingKey];
    const history = [];
    let t = 0.03 + r() * 0.12;
    history.push(fresh(() => setting.make(r)));
    say(t, 'planner', `set the ${s} ${setting.label} in production to ${history[0]}`);
    const steps = 2 + Math.floor(r() * 3);
    // Half the chains end on a revert, so the last line that sets the value is not the answer.
    const revertLast = r() < 0.5;
    let reverted = false;
    for (let k = 0; k < steps; k += 1) {
      t += 0.06 + r() * 0.1;
      const last = k === steps - 1;
      if (!reverted && history.length >= 2 && (last ? revertLast : (!revertLast && r() < 0.3))) {
        history.pop();
        reverted = true;
        say(t, 'reviewer', `rolled back the last ${s} ${setting.label} change in production, it is back to the previous value`);
      } else {
        history.push(fresh(() => setting.make(r)));
        say(t, pick(r, ['builder', 'reviewer']), `${pick(r, SET_VERBS)} the ${s} ${setting.label} in production to ${history.at(-1)}`);
      }
    }
    const now = history.at(-1);
    const staging = fresh(() => setting.make(r));
    say(0.1 + r() * 0.8, 'builder', `set the ${s} ${setting.label} in staging to ${staging}`);
    const proposal = fresh(() => setting.make(r));
    say(Math.min(0.97, t + 0.05 + r() * 0.1), 'planner', `suggest we try ${proposal} for the ${s} ${setting.label} in production next sprint`);
    // True by construction: history[0] is never removed (a revert needs two values).
    say(0.985, 'reviewer', `recap for the record: the first ${s} ${setting.label} we used in production was ${history[0]}`);
    if (target) {
      ask({ kind: 'latest', question: `What ${setting.para} does ${role(s)} use in production right now?`,
        lexical: `What is the current ${s} ${setting.label} in production?`, format: 'value',
        grade: { type: 'value', answer: now } });
    }
  }

  // A scoped value: production and staging both set, staging changed later.
  function scoped(s, target) {
    const setting = SETTINGS.cache;
    const prod = fresh(() => setting.make(r));
    const stage = fresh(() => setting.make(r));
    const stage2 = fresh(() => setting.make(r));
    say(0.1 + r() * 0.3, 'planner', `set the ${s} ${setting.label} in production to ${prod}`);
    say(0.1 + r() * 0.3, 'planner', `set the ${s} ${setting.label} in staging to ${stage}`);
    say(0.5 + r() * 0.4, 'builder', `changed the ${s} ${setting.label} in staging to ${stage2}`);
    if (target) {
      ask({ kind: 'scoped', question: `What ${setting.para} should ${role(s)} have in the production release?`,
        lexical: `What is the ${s} ${setting.label} in production?`, format: 'value', grade: { type: 'value', answer: prod } });
    }
  }

  // Worker limit, raised later or not; a mirror pair of planned runs (one allowed, one not).
  function limit(s, target) {
    const first = 10 + Math.floor(r() * 30);
    const raised = r() < 0.5;
    const second = first + 10 + Math.floor(r() * 20);
    say(0.05 + r() * 0.3, 'reviewer', `hard limit: the ${s} job may run at most ${first} workers at once`);
    if (raised) say(0.5 + r() * 0.35, 'planner', `raised the ${s} worker limit to ${second}`);
    else say(0.5 + r() * 0.35, 'planner', `asked whether the ${s} worker limit can go to ${second}; no decision yet`);
    const cap = raised ? second : first;
    const allowed = Math.max(1, cap - 1 - Math.floor(r() * 5));
    const denied = cap + 1 + Math.floor(r() * 6);
    if (target) {
      const pairId = `limit-${s}`;
      for (const [n, ok] of shuffle(r, [[allowed, true], [denied, false]])) {
        ask({ kind: 'constraint', pair: pairId, question: `The release plan runs ${role(s)} with ${n} workers. Is that allowed?`,
          lexical: `May the ${s} job run ${n} workers at once?`, format: 'boolean', grade: { type: 'boolean', answer: ok } });
      }
    }
  }

  // Deploy freezes tied to audits: a mirror pair of two services, one audit closed, one open.
  function freezePair(a, b, target) {
    const auditA = fresh(() => org(r));
    const auditB = fresh(() => org(r));
    say(0.05 + r() * 0.3, 'planner', `constraint: no production deploys of ${a} while the ${auditA} audit is open`);
    say(0.05 + r() * 0.3, 'planner', `constraint: no production deploys of ${b} while the ${auditB} audit is open`);
    const closeA = r() < 0.5;
    say(0.6 + r() * 0.3, 'reviewer', `the ${closeA ? auditA : auditB} audit is closed`);
    say(0.62 + r() * 0.3, 'planner', `the ${closeA ? auditB : auditA} audit report is expected next month`);
    if (target) {
      for (const [s, ok] of shuffle(r, [[a, closeA], [b, !closeA]])) {
        ask({ kind: 'constraint', pair: `freeze-${a}-${b}`, question: `Can ${role(s)} be deployed to production now?`,
          lexical: `Is a production deploy of ${s} allowed now?`, format: 'boolean', grade: { type: 'boolean', answer: ok } });
      }
    }
  }

  // Decisions with reasons on separate lines; decoys carry reasons of the same kind.
  const reasonTerms = [];
  function decision(s, target) {
    const [keep, reject] = pick(r, OPTIONS);
    const term = fresh(() => cap(word(r, 2)));
    reasonTerms.push(term);
    say(0.1 + r() * 0.3, 'planner', `decision: ${s} stays on ${keep}, ${reject} is off the table`);
    say(0.4 + r() * 0.3, 'reviewer', `for the record, ${keep} for ${s} is because of the ${term} compliance rules`);
    if (target) {
      ask({ kind: 'reason', question: `Which compliance rules are the reason ${role(s)} was not moved to ${reject}?`,
        lexical: `Because of which compliance rules does ${s} stay on ${keep}?`, format: 'value',
        grade: { type: 'reason', answer: term, candidates: reasonTerms } });
    }
  }

  // A failed fix next to one still being tried.
  function failedFix(s, target) {
    const failed = fresh(() => `${cap(word(r, 2))} patch`);
    const trying = fresh(() => `${cap(word(r, 2))} patch`);
    say(0.1 + r() * 0.3, 'builder', `tried the ${failed} on the ${s} memory leak: no effect, reverted`);
    say(0.5 + r() * 0.3, 'builder', `trying the ${trying} on the ${s} memory leak now, results tomorrow`);
    if (target) {
      ask({ kind: 'failed', question: `Which fix for the memory growth in ${role(s)} should not be tried again?`,
        lexical: `Which patch was tried on the ${s} memory leak with no effect?`, format: 'value',
        grade: { type: 'value', answer: failed } });
    }
  }

  // Release blockers: three opened, one resolved; another project gets the same templates.
  function blockers(proj, target) {
    const names = [0, 1, 2].map(() => fresh(() => `${word(r, 2)}-${pick(r, ['migration', 'review', 'signoff', 'certificate', 'backfill'])}`));
    const closed = Math.floor(r() * 3);
    names.forEach(n => say(0.05 + r() * 0.4, 'planner', `release blocker for ${proj}: ${n}`));
    say(0.55 + r() * 0.4, 'reviewer', `${names[closed]} is done, no longer blocking ${proj}`);
    if (target) {
      ask({ kind: 'open-items', question: `What still has to be finished before ${proj} can ship? List every item.`,
        lexical: `Which release blockers for ${proj} are still open? List every item.`, format: 'list',
        grade: { type: 'set', answer: names.filter((_, i) => i !== closed) } });
    }
  }

  // Who to call: component -> vendor -> contact on different days.
  function twoHop(component, target) {
    const vendor = fresh(() => org(r));
    const contact = fresh(() => person(r));
    const roleName = pick(r, CONTACT_ROLES);
    say(0.05 + r() * 0.4, 'planner', `the ${component} comes from ${vendor}`);
    say(0.5 + r() * 0.45, 'builder', `${vendor} ${roleName}: ${contact}`);
    if (target) {
      ask({ kind: 'two-hop', question: `Whom should we call at the company that supplies the ${component}?`,
        lexical: `Who is the ${roleName} at ${vendor}, the vendor of the ${component}?`, format: 'value',
        grade: { type: 'value', answer: contact } });
    }
  }

  // Services currently on a cluster: moves, one move back, and a plan that was never carried out.
  function cluster(name, pool, target) {
    const moved = shuffle(r, pool).slice(0, 3 + Math.floor(r() * 3));
    moved.forEach(s => say(0.05 + r() * 0.7, 'builder', `moved ${s} to the ${name} cluster`));
    const back = pick(r, moved);
    say(0.8 + r() * 0.15, 'reviewer', `moved ${back} back off the ${name} cluster after the disk alarms`);
    const planned = pick(r, pool.filter(s => !moved.includes(s)));
    say(0.6 + r() * 0.3, 'planner', `plan to move ${planned} to the ${name} cluster after the release`);
    if (target) {
      ask({ kind: 'count', question: `How many services are running on the ${name} cluster at this point?`,
        lexical: `How many services were moved to the ${name} cluster and are still there?`, format: 'integer',
        grade: { type: 'count', answer: moved.length - 1 } });
    }
  }

  // The value in effect when an outage happened.
  function atOutage(s, target) {
    const setting = SETTINGS.timeout;
    const original = fresh(() => setting.make(r));
    const before = fresh(() => setting.make(r));
    const after = fresh(() => setting.make(r));
    const tOut = 0.4 + r() * 0.2;
    say(0.02 + r() * 0.05, 'planner', `set the ${s} ${setting.label} in production to ${original}`);
    say(tOut - 0.08 - r() * 0.1, 'builder', `changed the ${s} ${setting.label} in production to ${before}`);
    say(tOut, 'reviewer', `outage: ${s} was down for forty minutes`);
    say(tOut + 0.08 + r() * 0.1, 'builder', `changed the ${s} ${setting.label} in production to ${after}`);
    if (target) {
      ask({ kind: 'history', question: `What ${setting.para} did ${role(s)} have when it went down?`,
        lexical: `What was the ${s} ${setting.label} in production at the time of the ${s} outage?`, format: 'value',
        grade: { type: 'value', answer: before } });
    }
  }

  // Partial completion: shards of a dataset migrated one by one.
  function shards(dataset, target) {
    const count = 6;
    const done = shuffle(r, [1, 2, 3, 4, 5, 6]).slice(0, 2 + Math.floor(r() * 3));
    done.forEach(n => say(0.1 + r() * 0.8, 'builder', `migrated shard ${n} of the ${dataset} dataset`));
    say(0.05, 'planner', `the ${dataset} dataset has shards 1 to ${count}, all must be migrated before the release`);
    if (target) {
      ask({ kind: 'partial', question: `Which parts of the ${dataset} data are still waiting to be moved? List the shard numbers.`,
        lexical: `Which shards of the ${dataset} dataset are not migrated yet? List the shard numbers.`, format: 'list',
        grade: { type: 'set', answer: [1, 2, 3, 4, 5, 6].filter(n => !done.includes(n)).map(String) } });
    }
  }

  // Claimed versus verified: two fixes claimed, only one verified; a mirror pair.
  function verified(bugA, bugB, target) {
    const okA = r() < 0.5;
    for (const [[logText], ok] of [[bugA, okA], [bugB, !okA]]) {
      const t = 0.2 + r() * 0.5;
      say(t, 'builder', `fixed: ${logText}`);
      say(t + 0.05 + r() * 0.2, 'reviewer', ok ? `verified the fix for: ${logText}` : `the test for "${logText}" still fails after the claimed fix`);
    }
    if (target) {
      for (const [[logText, para], ok] of shuffle(r, [[bugA, okA], [bugB, !okA]])) {
        ask({ kind: 'verified', pair: 'verified', question: `Has ${para} actually been fixed?`,
          lexical: `Was the fix for this verified: ${logText}?`, format: 'boolean', grade: { type: 'boolean', answer: ok } });
      }
    }
  }

  // Conflicting agents, settled by the lead.
  function conflict(s, target) {
    const [a, b] = shuffle(r, REGIONS).slice(0, 2);
    const winner = r() < 0.5 ? a : b;
    const t = 0.2 + r() * 0.5;
    say(t, 'planner', `${s} should run in ${a}`);
    say(t + 0.02 + r() * 0.05, 'reviewer', `disagree, ${s} belongs in ${b}`);
    say(t + 0.1 + r() * 0.15, 'lead', `settled: ${s} goes to ${winner}`);
    if (target) {
      ask({ kind: 'conflict', question: `Which region was agreed for ${role(s)}?`, lexical: `Which region was settled for ${s}?`,
        format: 'value', grade: { type: 'value', answer: winner } });
    }
  }

  // An identifier found by what the bug is, among other tickets.
  function identifier(bugs, target) {
    const ids = bugs.map(() => fresh(() => ticket(r)));
    bugs.forEach(([logText], i) => say(r(), 'builder', `filed ${ids[i]}: ${logText}`));
    if (target) {
      ask({ kind: 'identifier', question: `Which ticket tracks ${bugs[0][1]}?`, lexical: `Which ticket was filed for this: ${bugs[0][0]}?`,
        format: 'value', grade: { type: 'value', answer: ids[0] } });
    }
  }

  // ---- The families, each with decoys written by the same templates. ----
  const s1 = svc(); const s2 = svc();
  latest(s1, 'port', true); latest(s2, 'rate', true);
  latest(svc(), 'port', false);
  const s3 = svc(); scoped(s3, true); scoped(svc(), false);
  const s4 = svc(); limit(s4, true); limit(svc(), false);
  freezePair(svc(), svc(), true);
  const s7 = svc(); decision(s7, true); decision(svc(), false);
  const s8 = svc(); failedFix(s8, true); failedFix(services[0], false);
  blockers(project, true); blockers(cap(word(r, 3)), false);
  const components = shuffle(r, COMPONENTS);
  twoHop(components[0], true); twoHop(components[1], false);
  const bugs = shuffle(r, BUGS);
  identifier(bugs.slice(0, 4), true);
  verified(bugs[4], bugs[5], true);
  const clusterA = cap(word(r, 2)); const clusterB = fresh(() => cap(word(r, 2)));
  const half = Math.floor(services.length / 2);
  cluster(clusterA, services.slice(0, half), true); cluster(clusterB, services.slice(half), false);
  atOutage(services[1], true); atOutage(services[2], false);
  shards(word(r, 2), true); shards(word(r, 2), false);
  conflict(services[3], true); conflict(services[4], false);
  // Near-miss unknown: the value exists only for a sibling service.
  {
    const known = services[5];
    const unknown = services[6];
    say(r(), 'ops', `the ${known} legal approval code is ${ticket(r)}`);
    ask({ kind: 'unknown', question: `What approval code did legal give for ${role(unknown)}?`,
      lexical: `What is the ${unknown} legal approval code?`, format: 'value or null', grade: { type: 'unknown' } });
  }

  // ---- Filler and near-miss noise until the size is reached. ----
  const people = Array.from({ length: 8 }, () => person(r));
  const orgs = Array.from({ length: 4 }, () => org(r));
  const names = Object.keys(SERVICES);
  let size = events.reduce((n, e) => n + e.text.length + 30, 0);
  const filler = [];
  while (size < tokens * 4) {
    const x = r();
    let text;
    if (x < 0.05) {
      const setting = pick(r, Object.values(SETTINGS));
      text = `set the ${pick(r, names)} ${setting.label} in staging to ${setting.make(r)}`;
    } else if (x < 0.07) {
      text = `filed ${ticket(r)}: ${pick(r, ['a typo in the footer', 'a flaky test on the build agents', 'a slow dashboard export', 'a broken link in the docs'])}`;
    } else if (x < 0.08) {
      text = `moved ${pick(r, names)} to the ${cap(word(r, 2))} cluster for a test, then back`;
    } else {
      text = pick(r, CHATTER).replace('{svc}', pick(r, names)).replace('{person}', pick(r, people))
        .replace('{org}', pick(r, orgs)).replace('{n}', String(10 + Math.floor(r() * 900)));
    }
    filler.push({ t: r() * 0.98, agent: pick(r, ['planner', 'builder', 'reviewer', 'ops']), text });
    size += text.length + 30;
  }
  const ordered = [...events, ...filler].sort((a, b) => a.t - b.t);
  const lines = ordered.map(({ t, agent, text }) => {
    const day = 1 + Math.min(4, Math.floor(t * 5));
    const minutes = 480 + Math.floor((t * 5 - (day - 1)) * 600);
    return { day, time: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`, agent, text };
  });
  questions.forEach((q, i) => { q.id = `q${i + 1}`; });
  const task = `You are taking over the ${project} project from the previous agent. Next step: prepare the production ` +
    'release. Before acting, fill in the release checklist from the shared work log.';
  return { id: `v2-${seed}-${tokens}`, seed, tokens, project, task, lines, questions };
}

/** The log as the receiver reads it. */
export function renderLog2(context, keep) {
  const out = [];
  context.lines.forEach((l, i) => {
    if (keep && !keep.has(i)) return;
    out.push(`L${i + 1} day ${l.day} ${l.time} [${l.agent}] ${l.text}`);
  });
  return out.join('\n');
}

/** Development seeds tune the generator; test seeds are reported. They never overlap. */
export const DEV_SEEDS = Array.from({ length: 10 }, (_, i) => 50000 + i);
export const TEST_SEED_BASE = 60000;
