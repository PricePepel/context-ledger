// X1 v2: the vocabulary the context generator (items2.mjs) draws from, and its small helpers.
// Everything is invented. Nothing runs on import.

const ONSETS = ['b', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'br', 'dr', 'kr', 'pl', 'st', 'tr', 'vel', 'or'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'ea', 'io'];
const CODAS = ['', 'n', 'r', 'l', 's', 'th', 'x', 'nd', 'rk'];
export const pick = (r, list) => list[Math.floor(r() * list.length)];
export const cap = s => s[0].toUpperCase() + s.slice(1);
export const shuffle = (r, list) => list.map(x => [r(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
export function word(r, syllables = 2) {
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
export const SETTINGS = {
  port: { label: 'port', para: 'port', make: r => String(2000 + Math.floor(r() * 7000)) },
  timeout: { label: 'timeout', para: 'time limit in seconds', make: r => String(5 + Math.floor(r() * 115)) },
  cache: { label: 'cache size', para: 'memory cache in MB', make: r => String(64 * (1 + Math.floor(r() * 30))) },
  batch: { label: 'batch size', para: 'number of records per batch', make: r => String(8 + Math.floor(r() * 120)) },
  rate: { label: 'rate limit', para: 'request ceiling per minute', make: r => String(50 * (1 + Math.floor(r() * 40))) },
};
export const SET_VERBS = ['set', 'changed', 'bumped', 'moved', 'switched'];
export const BUGS = [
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
export const OPTIONS = [['Postgres', 'Mongo'], ['Kafka', 'RabbitMQ'], ['gRPC', 'REST'], ['Redis', 'Memcached'], ['S3', 'local disk'], ['Envoy', 'Nginx']];
export const COMPONENTS = ['license server', 'GPU pool', 'payment module', 'sensor kit', 'translation engine', 'SMS relay', 'font service'];
export const CONTACT_ROLES = ['account manager', 'support lead', 'sales engineer'];
export const REGIONS = ['eu-west', 'us-east', 'ap-south', 'eu-north', 'us-west'];
export const CHATTER = [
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

/**
 * Every proposition a chatter line states, for the fact list: [[entity, attribute, value, more], ...].
 * WRITER_SYSTEM names none of these kinds, so each is marked `unnamed`. Each line is its own
 * observation (a later report is a new fact, not an update), so none is folded. So several unnamed
 * facts can share an entity and attribute, all "current": a consumer judging conflicts or the latest
 * value should skip unnamed facts or order them by their source line.
 */
export function chatterFacts(template, { svc, person: who, org: company, n }) {
  const u = { unnamed: true };
  const open = { unnamed: true, status: 'open' };
  return [
    [[svc, 'test suite', 'two flaky cases, both green on retry', u]],
    [[svc, 'dashboard layout', `pairing with ${who} this afternoon`, u]],
    [[svc, 'blockers', 'nothing blocking', u], [who, 'availability', 'out tomorrow', u]],
    [[svc, 'overnight errors', `${n}, all from one client`, u]],
    [[svc, 'migration script dry run', 'needed before Thursday', open]],
    [[svc, 'runbook', `draft by ${who}, reviewed with comments`, u]],
    [[svc, 'memory peak in the load test', `${n} MB`, u]],
    [[svc, 'feature flags', 'renamed to match the new naming scheme', u]],
    [[svc, 'docs', 'still mention the old staging host, fix pending', open]],
    [[`call with ${company}`, 'date', 'moved to next week, agenda unchanged', u]],
    [[svc, 'p95 latency', `${n} ms, within budget`, u]],
    [[svc, 'deploy alert', 'fires on every deploy, discussion opened', open]],
    [['offsite lunch', 'receipts', `handled by ${who}`, u]],
    [[svc, 'repository', 'stale branches cleaned up', u]],
  ][CHATTER.indexOf(template)];
}

export function person(r) { return `${cap(word(r, 2))} ${cap(word(r, 2))}`; }
export function org(r) { return `${cap(word(r, 2))} ${pick(r, ['Labs', 'Systems', 'Works', 'Group', 'Partners'])}`; }
export function ticket(r) {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return `${L[Math.floor(r() * 24)]}${L[Math.floor(r() * 24)]}${L[Math.floor(r() * 24)]}-${String(10000 + Math.floor(r() * 89999))}`;
}

/**
 * The generator's ground truth as fact records, in the shape the shared-memory writers use:
 * { entity, attribute, value, scope, status, history, source: ['L12', ...] }. Facts marked
 * `fold` (staging values, which filler lines may set again) are merged per entity, attribute
 * and scope in log order: the last value is current, earlier ones are its history.
 * `ordered` is the log's events in line order; each fact holds the events that state it.
 */
export function finishFacts(facts, ordered) {
  const line = new Map(ordered.map((e, i) => [e, i]));
  const source = events => [...new Set(events.map(e => line.get(e)))].sort((a, b) => a - b).map(i => `L${i + 1}`);
  const out = facts.filter(f => !f.fold).map(({ events, ...f }) => ({ ...f, source: source(events) }));
  const folded = new Map();
  for (const f of facts.filter(x => x.fold).sort((a, b) => line.get(a.events[0]) - line.get(b.events[0]))) {
    const key = `${f.entity}|${f.attribute}|${f.scope}`;
    const prev = folded.get(key);
    // A value stated again unchanged is not a change: it adds a source, not a history entry.
    const history = prev && prev.value !== f.value ? [...prev.history, prev.value] : prev?.history ?? [];
    folded.set(key, prev ? { ...prev, value: f.value, history, events: [...prev.events, ...f.events] } : { ...f, history: [] });
  }
  for (const { events, fold, ...f } of folded.values()) out.push({ ...f, source: source(events) });
  return out;
}
