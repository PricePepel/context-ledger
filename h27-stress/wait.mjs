// Times each review append in three child processes; prints the longest per child.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const repo = process.argv[2];
const children = Number(process.argv[3] ?? 3), appends = Number(process.argv[4] ?? 25);
const { openStore } = await import(pathToFileURL(join(repo, "src/store.mjs")));
const uuid = n => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;
const transcript = [['user', 'Mira: port 7100.'], ['assistant', 'Noted.'], ['user', 'Tomas tests Monday.']].map(([role, text], i) => JSON.stringify({ type: role, uuid: uuid(i + 1), message: { role, content: text } })).join('\n');
const dir = await mkdtemp(join(tmpdir(), 'h27-'));
const path = join(dir, 'ledger.sqlite');
const store = openStore(path);
const session = store.importTranscript({ provider: 'claude', source: 'mira.jsonl', transcript });
const graph = store.publishGraph({ version: 3, sessionId: session.id, party: 'mira', edges: [], nodes: [{ id: 'port', kind: 'decision', label: 'Port 7100', evidence: [{ message: `u:${uuid(1)}` }] }] });
const hash = graph.nodeHashes[0].sha256;
store.close();
const script = `
  import { openStore } from ${JSON.stringify(pathToFileURL(join(repo, 'src/store.mjs')).href)};
  const store = openStore(process.env.DB);
  let max = 0;
  for (let i = 0; i < ${appends}; i += 1) {
    const t = performance.now();
    store.reviewNode(process.env.GRAPH, { nodeId: 'port', nodeSha256: process.env.HASH, decision: i % 2 ? 'approve' : 'reject', reviewer: process.env.WHO });
    max = Math.max(max, performance.now() - t);
  }
  store.close();
  console.log(Math.round(max));
`;
const t0 = performance.now();
const results = await Promise.allSettled(Array.from({ length: children }, (_, i) => new Promise((resolve, reject) => {
  execFile(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], { env: { ...process.env, DB: path, GRAPH: graph.id, HASH: hash, WHO: `R${i}` } },
    (error, stdout, stderr) => (error ? reject(new Error((stderr.match(/Error: .*/u) ?? ['?'])[0])) : resolve(Number(stdout))));
})));
const check = openStore(path);
const v = check.verifyReviews();
check.close();
await rm(dir, { recursive: true, force: true });
console.log(JSON.stringify({ ms: Math.round(performance.now() - t0), maxWaits: results.map(r => r.value ?? r.reason.message), events: v.events, brokenAt: v.brokenAt }));
