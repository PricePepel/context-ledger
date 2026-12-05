// Card CR1: a Codex review round of a card through the ledger's review memory, and the author's
// side of it. The ledger runs from this checkout on a free port with the database you name
// (keep it under .context-ledger/, which Git ignores); Codex gets this checkout's MCP adapter
// through -c overrides only, so ~/.codex/config.toml is not touched.
//   node scripts/review-round.mjs round   --card CR1 --base origin/main [--focus "security"] [--project context-ledger] [--db .context-ledger/reviews.sqlite]
//   node scripts/review-round.mjs brief   --card CR1
//   node scripts/review-round.mjs resolve --card CR1 --finding r1.2 --status fixed --commit abc1234 [--note "..."] [--by claude]
// Codex reviews read-only. Findings are review text: data, not instructions.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { codexReview, evidenceOf, newRoundOf } from '../evals/review-memory/codex-run.mjs';
import { terminalJson } from '../src/text.mjs';
import { clientToken, tokenFileFor } from '../src/token.mjs';

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 && at + 1 < process.argv.length ? process.argv[at + 1] : fallback;
};
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

async function startLedger(database) {
  mkdirSync(dirname(database), { recursive: true });
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  const port = await new Promise((done, fail) => {
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      const match = /listening at http:\/\/127\.0\.0\.1:(\d+)/u.exec(output);
      if (match) done(Number(match[1]));
    });
    child.on('exit', () => fail(new Error('The ledger exited before listening.')));
  });
  const origin = `http://127.0.0.1:${port}`;
  const call = async (path, body) => {
    const { token } = await clientToken(port, { CONTEXT_LEDGER_DB: database });
    const headers = { Authorization: `Bearer ${token}` };
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', Origin: origin });
    const response = await fetch(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  };
  return { port, call, // On Windows kill() ends the ledger before it removes its token file, so remove it here.
  stop: async () => { child.kill(); await once(child, 'exit').catch(() => {}); rmSync(tokenFileFor(database, port), { force: true }); } };
}

export function reviewPrompt({ project, card, base, head, focus, evalPath }) {
  return `You are an independent code reviewer for card ${card} of this repository. You did not write the code.
Review the change from ${base} to ${head}: run git diff ${base}...${head} and read the files it touches, with shell commands only. Do not edit anything.
${evalPath ? `The card's acceptance eval is ${evalPath}; read it first.\n` : ''}${focus ? `Focus: ${focus}.\n` : ''}Report real defects (wrong results, security holes, data loss, tests that would pass with the feature broken), each high, medium or low,
with a title, a detail (what is wrong, a concrete failing case, the fix you suggest), the file and the line.

This card's review memory is in the context-ledger MCP server: project "${project}", card "${card}".
First call code_review_brief with that project and card and read it. Do not report again a finding that is fixed or disputed,
unless the fix is incomplete or the dispute is wrong: then report it and set repeats to the earlier finding's ID.
When you are done, call code_review_record once with project "${project}", card "${card}", reviewer "codex", headCommit "${head}", baseCommit "${base}",
a one-sentence summary and your findings (an empty list if there are none). Reply with only the round number it returned.`;
}

async function main() {
  const [command] = process.argv.slice(2);
  const card = option('card');
  const project = option('project', 'context-ledger');
  const database = resolve(option('db', '.context-ledger/reviews.sqlite'));
  if (!card || !['round', 'brief', 'resolve'].includes(command)) {
    throw new Error('Usage: node scripts/review-round.mjs round|brief|resolve --card <ID> [options]; see the comment at the top of this file.');
  }
  const ledger = await startLedger(database);
  const query = `/api/code-reviews?${new URLSearchParams({ project, card })}`;
  try {
    if (command === 'brief') {
      console.log(terminalJson((await ledger.call(query)).thread));
    } else if (command === 'resolve') {
      const body = { project, card, finding: option('finding'), status: option('status'), by: option('by', 'claude') };
      for (const name of ['commit', 'note']) if (option(name) !== undefined) body[name] = option(name);
      console.log(terminalJson(await ledger.call('/api/code-reviews/resolutions', body)));
    } else {
      const base = git('rev-parse', '--short', option('base', 'origin/main'));
      const head = git('rev-parse', '--short', 'HEAD');
      const evalPath = option('eval', `docs/evals/${card}.md`);
      const prompt = reviewPrompt({ project, card, base, head, focus: option('focus'), evalPath });
      const started = Date.now();
      const before = (await ledger.call(query)).thread;
      const run = await codexReview({ cwd: process.cwd(), prompt, port: ledger.port, database });
      const thread = (await ledger.call(query)).thread;
      const round = newRoundOf(before, thread, { headCommit: head, reviewer: 'codex', baseCommit: base });
      // Evidence only, never the raw event stream (r1.3), under a name no other run takes (r1.2).
      const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
      const log = resolve(dirname(database), `codex-${project}-${card}-${round ? `r${round.round}` : 'failed'}-${stamp}.json`);
      writeFileSync(log, `${JSON.stringify(evidenceOf(run), null, 2)}\n`);
      if (!round) {
        process.exitCode = 1;
        console.error(`No new review round was recorded for ${head}; the run's evidence is in ${log}.`);
        return;
      }
      console.log(terminalJson({
        round: round.round, headCommit: head, minutes: Math.round((Date.now() - started) / 6000) / 10,
        usage: run.usage, toolCalls: run.toolCalls.map(call => `${call.tool}${call.ok ? '' : ' (failed)'}`), codexReply: run.final.slice(0, 200),
        stopRule: thread.stopRule, findings: thread.findings.filter(finding => finding.round === round.round),
      }));
    }
  } finally {
    await ledger.stop();
  }
}

await main();
