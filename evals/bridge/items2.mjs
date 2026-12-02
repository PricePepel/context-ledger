// X1 v2: hand-off contexts whose checks need state, not keyword lookup
// (docs/evals/X1.md, "X1 v2: the hand-off data set").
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
import { BUGS, CHATTER, COMPONENTS, CONTACT_ROLES, OPTIONS, REGIONS, SERVICES, SETTINGS, SET_VERBS, cap, chatterFacts, finishFacts, org,
  person, pick, shuffle, ticket, word } from './items2-data.mjs';

export { SERVICES };


/**
 * One context. tokens: target size by chars/4.
 * Returns { id, seed, tokens, project, task, lines: [{day, time, agent, text}],
 *           questions: [{id, kind, question, lexical, format, grade, pair?}],
 *           facts: the ground truth as fact records (finishFacts in items2-data.mjs) }.
 * format tells the receiver what to write; grade is what grade2.mjs checks.
 */
export function makeContext2(seed, tokens) {
  const r = rng(seed);
  const project = cap(word(r, 3));
  const services = shuffle(r, Object.keys(SERVICES));
  const taken = new Set();
  const fresh = make => { for (let k = 0; k < 5000; k += 1) { const v = make(); if (!taken.has(v)) { taken.add(v); return v; } } throw new Error('no fresh value'); };
  const events = [];
  const say = (t, agent, text) => { const e = { t: Math.max(0, Math.min(0.999, t)), agent, text }; events.push(e); return e; };
  // Ground truth, recorded beside the log; recording never draws from r, so the log is unchanged.
  const facts = [];
  const fact = (entity, attribute, value, more, ...evs) =>
    facts.push({ entity, attribute, value, scope: 'none', status: 'current', history: [], ...more, events: evs });
  const questions = [];
  const ask = (q) => questions.push(q);
  const role = svc => SERVICES[svc];
  let next = 0;
  const svc = () => services[next++];   // each family takes its own services

  services.forEach((s, i) => fact(s, 'role', role(s), {}, say(0.001 + i * 0.001, 'planner', `note: ${s} is ${role(s)}`)));

  // Latest production value: revisions, one revert, a staging decoy, a late recap of an old
  // value, and a proposal that is never adopted.
  function latest(s, settingKey, target) {
    const setting = SETTINGS[settingKey];
    const history = [];
    let t = 0.03 + r() * 0.12;
    history.push(fresh(() => setting.make(r)));
    const evs = [say(t, 'planner', `set the ${s} ${setting.label} in production to ${history[0]}`)];
    const states = [history[0]];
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
        evs.push(say(t, 'reviewer', `rolled back the last ${s} ${setting.label} change in production, it is back to the previous value`));
      } else {
        history.push(fresh(() => setting.make(r)));
        evs.push(say(t, pick(r, ['builder', 'reviewer']), `${pick(r, SET_VERBS)} the ${s} ${setting.label} in production to ${history.at(-1)}`));
      }
      states.push(history.at(-1));
    }
    const now = history.at(-1);
    const staging = fresh(() => setting.make(r));
    fact(s, setting.label, staging, { scope: 'staging', fold: true }, say(0.1 + r() * 0.8, 'builder', `set the ${s} ${setting.label} in staging to ${staging}`));
    const proposal = fresh(() => setting.make(r));
    fact(s, setting.label, proposal, { scope: 'production', status: 'proposed' },
      say(Math.min(0.97, t + 0.05 + r() * 0.1), 'planner', `suggest we try ${proposal} for the ${s} ${setting.label} in production next sprint`));
    fact(s, setting.label, now, { scope: 'production', history: states.slice(0, -1) }, ...evs);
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
    fact(s, setting.label, prod, { scope: 'production' }, say(0.1 + r() * 0.3, 'planner', `set the ${s} ${setting.label} in production to ${prod}`));
    fact(s, setting.label, stage, { scope: 'staging', fold: true }, say(0.1 + r() * 0.3, 'planner', `set the ${s} ${setting.label} in staging to ${stage}`));
    fact(s, setting.label, stage2, { scope: 'staging', fold: true }, say(0.5 + r() * 0.4, 'builder', `changed the ${s} ${setting.label} in staging to ${stage2}`));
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
    const e1 = say(0.05 + r() * 0.3, 'reviewer', `hard limit: the ${s} job may run at most ${first} workers at once`);
    const e2 = raised ? say(0.5 + r() * 0.35, 'planner', `raised the ${s} worker limit to ${second}`)
      : say(0.5 + r() * 0.35, 'planner', `asked whether the ${s} worker limit can go to ${second}; no decision yet`);
    if (raised) fact(s, 'worker limit', String(second), { history: [String(first)] }, e1, e2);
    else { fact(s, 'worker limit', String(first), {}, e1); fact(s, 'worker limit', String(second), { status: 'proposed' }, e2); }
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
    const fa = say(0.05 + r() * 0.3, 'planner', `constraint: no production deploys of ${a} while the ${auditA} audit is open`);
    const fb = say(0.05 + r() * 0.3, 'planner', `constraint: no production deploys of ${b} while the ${auditB} audit is open`);
    const closeA = r() < 0.5;
    const shut = say(0.6 + r() * 0.3, 'reviewer', `the ${closeA ? auditA : auditB} audit is closed`);
    const open = say(0.62 + r() * 0.3, 'planner', `the ${closeA ? auditB : auditA} audit report is expected next month`);
    for (const [svc2, audit, e, lifted] of [[a, auditA, fa, closeA], [b, auditB, fb, !closeA]]) {
      fact(svc2, 'deploy freeze', `no production deploys while the ${audit} audit is open`,
        { scope: 'production', status: lifted ? 'lifted' : 'in force' }, e, lifted ? shut : open);
      fact(`${audit} audit`, 'state', lifted ? 'closed' : 'open, report expected next month', { status: lifted ? 'closed' : 'open' }, lifted ? shut : open);
    }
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
    fact(s, 'decision', `stays on ${keep}, ${reject} is off the table`, {}, say(0.1 + r() * 0.3, 'planner', `decision: ${s} stays on ${keep}, ${reject} is off the table`));
    fact(s, 'decision reason', `the ${term} compliance rules`, {}, say(0.4 + r() * 0.3, 'reviewer', `for the record, ${keep} for ${s} is because of the ${term} compliance rules`));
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
    fact(`${s} memory leak`, 'fix', failed, { status: 'failed' }, say(0.1 + r() * 0.3, 'builder', `tried the ${failed} on the ${s} memory leak: no effect, reverted`));
    fact(`${s} memory leak`, 'fix', trying, { status: 'trying' }, say(0.5 + r() * 0.3, 'builder', `trying the ${trying} on the ${s} memory leak now, results tomorrow`));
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
    const opened = names.map(n => say(0.05 + r() * 0.4, 'planner', `release blocker for ${proj}: ${n}`));
    const done = say(0.55 + r() * 0.4, 'reviewer', `${names[closed]} is done, no longer blocking ${proj}`);
    names.forEach((n, i) => fact(proj, 'release blocker', n, { status: i === closed ? 'closed' : 'open' }, opened[i], ...(i === closed ? [done] : [])));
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
    fact(component, 'vendor', vendor, {}, say(0.05 + r() * 0.4, 'planner', `the ${component} comes from ${vendor}`));
    fact(vendor, roleName, contact, {}, say(0.5 + r() * 0.45, 'builder', `${vendor} ${roleName}: ${contact}`));
    if (target) {
      ask({ kind: 'two-hop', question: `Whom should we call at the company that supplies the ${component}?`,
        lexical: `Who is the ${roleName} at ${vendor}, the vendor of the ${component}?`, format: 'value',
        grade: { type: 'value', answer: contact } });
    }
  }

  // Services currently on a cluster: moves, one move back, and a plan that was never carried out.
  function cluster(name, pool, target) {
    const moved = shuffle(r, pool).slice(0, 3 + Math.floor(r() * 3));
    const ins = moved.map(s => say(0.05 + r() * 0.7, 'builder', `moved ${s} to the ${name} cluster`));
    const back = pick(r, moved);
    const out = say(0.8 + r() * 0.15, 'reviewer', `moved ${back} back off the ${name} cluster after the disk alarms`);
    fact(`${name} cluster`, 'members', moved.filter(s => s !== back), {}, ...ins, out);
    const planned = pick(r, pool.filter(s => !moved.includes(s)));
    fact(planned, 'cluster after the release', name, { status: 'proposed' }, say(0.6 + r() * 0.3, 'planner', `plan to move ${planned} to the ${name} cluster after the release`));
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
    const o1 = say(0.02 + r() * 0.05, 'planner', `set the ${s} ${setting.label} in production to ${original}`);
    const o2 = say(tOut - 0.08 - r() * 0.1, 'builder', `changed the ${s} ${setting.label} in production to ${before}`);
    const down = say(tOut, 'reviewer', `outage: ${s} was down for forty minutes`);
    const o3 = say(tOut + 0.08 + r() * 0.1, 'builder', `changed the ${s} ${setting.label} in production to ${after}`);
    fact(s, setting.label, after, { scope: 'production', history: [original, before] }, o1, o2, o3);
    fact(s, `${setting.label} at the outage`, before, { scope: 'production' }, o2, down);
    fact(s, 'outage', 'down for forty minutes', { status: 'closed' }, down);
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
    const moves = done.map(n => say(0.1 + r() * 0.8, 'builder', `migrated shard ${n} of the ${dataset} dataset`));
    const all = say(0.05, 'planner', `the ${dataset} dataset has shards 1 to ${count}, all must be migrated before the release`);
    fact(`${dataset} dataset`, 'migrated shards', [...done].sort((x, y) => x - y).map(String), {}, ...moves);
    fact(`${dataset} dataset`, 'pending shards', [1, 2, 3, 4, 5, 6].filter(n => !done.includes(n)).map(String), { status: 'open' }, all, ...moves);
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
      const claim = say(t, 'builder', `fixed: ${logText}`);
      fact(logText, 'fix', ok ? 'verified' : 'claimed, the test still fails', { status: ok ? 'verified' : 'claimed' }, claim,
        say(t + 0.05 + r() * 0.2, 'reviewer', ok ? `verified the fix for: ${logText}` : `the test for "${logText}" still fails after the claimed fix`));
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
    const c1 = say(t, 'planner', `${s} should run in ${a}`);
    const c2 = say(t + 0.02 + r() * 0.05, 'reviewer', `disagree, ${s} belongs in ${b}`);
    fact(s, 'region', winner, {}, c1, c2, say(t + 0.1 + r() * 0.15, 'lead', `settled: ${s} goes to ${winner}`));
    if (target) {
      ask({ kind: 'conflict', question: `Which region was agreed for ${role(s)}?`, lexical: `Which region was settled for ${s}?`,
        format: 'value', grade: { type: 'value', answer: winner } });
    }
  }

  // An identifier found by what the bug is, among other tickets.
  function identifier(bugs, target) {
    const ids = bugs.map(() => fresh(() => ticket(r)));
    bugs.forEach(([logText], i) => fact(ids[i], 'issue', logText, {}, say(r(), 'builder', `filed ${ids[i]}: ${logText}`)));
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
    const at = r();
    const code = ticket(r);
    fact(known, 'legal approval code', code, {}, say(at, 'ops', `the ${known} legal approval code is ${code}`));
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
    let said = [];  // the facts the filler line states: [[entity, attribute, value, more], ...]
    if (x < 0.05) {
      const setting = pick(r, Object.values(SETTINGS));
      const name = pick(r, names);
      const value = setting.make(r);
      text = `set the ${name} ${setting.label} in staging to ${value}`;
      said = [[name, setting.label, value, { scope: 'staging', fold: true }]];
    } else if (x < 0.07) {
      const id = ticket(r);
      const what = pick(r, ['a typo in the footer', 'a flaky test on the build agents', 'a slow dashboard export', 'a broken link in the docs']);
      text = `filed ${id}: ${what}`;
      said = [[id, 'issue', what, {}]];
    } else if (x < 0.08) {
      const name = pick(r, names);
      const where = cap(word(r, 2));
      text = `moved ${name} to the ${where} cluster for a test, then back`;
      // WRITER_SYSTEM names cluster membership; a test move leaves it unchanged, so the move itself is unnamed.
      said = [[name, 'cluster test move', `${where}, then back`, { unnamed: true, related: 'cluster membership', status: 'closed' }]];
    } else {
      // Same draws in the same order as before: template, service, person, organisation, number.
      const tpl = pick(r, CHATTER);
      const v = { svc: pick(r, names), person: pick(r, people), org: pick(r, orgs), n: String(10 + Math.floor(r() * 900)) };
      text = tpl.replace('{svc}', v.svc).replace('{person}', v.person).replace('{org}', v.org).replace('{n}', v.n);
      said = chatterFacts(tpl, v);
    }
    const item = { t: r() * 0.98, agent: pick(r, ['planner', 'builder', 'reviewer', 'ops']), text };
    filler.push(item);
    for (const one of said) fact(...one, item);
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
  return { id: `v2-${seed}-${tokens}`, seed, tokens, project, task, lines, questions, facts: finishFacts(facts, ordered) };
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
