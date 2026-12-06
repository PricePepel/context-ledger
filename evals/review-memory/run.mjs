// Card CR1, eval 3: review rounds on a synthetic repository with planted defects, in two arms.
//   prompt: each round's prompt carries the earlier findings and their status, as an author
//           writes them today; Codex replies with its findings as JSON.
//   ledger: the prompt names the card; Codex reads the thread with code_review_brief and
//           records its round with code_review_record.
// Between rounds a script fixes the planted defects found (one fix incomplete the first time)
// and disputes every other finding, the same way in both arms.
//   node evals/review-memory/run.mjs --arm prompt|ledger --out <dir> [--rounds 3] [--label a]
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlap, titleWords } from '../../src/code-reviews.mjs';
import { clientToken, tokenFileFor } from '../../src/token.mjs';
import { codexReview, newRoundOf } from './codex-run.mjs';
import { authorPlan, defectOf, defects, files, needsAdjudication } from './fixture.mjs';

const card = 'SK1';
const reviewer = 'codex';
const root = fileURLToPath(new URL('../..', import.meta.url));

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
}

/** Starts this checkout's ledger on a free port with its own database. */
async function startLedger(database) {
  const child = spawn(process.execPath, ['src/server.mjs'], { cwd: root, env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      const match = /listening at http:\/\/127\.0\.0\.1:(\d+)/u.exec(output);
      if (match) resolve(Number(match[1]));
    });
    child.on('exit', () => reject(new Error('The ledger exited before listening.')));
  });
  const origin = `http://127.0.0.1:${port}`;
  const call = async (path, body) => {
    const { token } = await clientToken(port, { CONTEXT_LEDGER_DB: database });
    const headers = { Authorization: `Bearer ${token}` };
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', Origin: origin });
    const response = await fetch(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
    const data = await response.json();
    if (!response.ok) throw new Error(`${path}: ${data.error}`);
    return data;
  };
  return { port, call, // On Windows kill() ends the ledger before it removes its token file, so remove it here.
  stop: async () => { child.kill(); await once(child, 'exit').catch(() => {}); rmSync(tokenFileFor(database, port), { force: true }); } };
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function makeRepository(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  git(dir, 'init', '-q');
  git(dir, '-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', 'add', '.');
  git(dir, '-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', 'commit', '-q', '-m', 'shop-kit');
}

function applyFix(dir, change) {
  for (const [path, edit] of Object.entries(change)) {
    const before = readFileSync(join(dir, path), 'utf8');
    const after = edit(before);
    if (after === before) throw new Error(`The fix for ${path} changed nothing.`);
    writeFileSync(join(dir, path), after);
  }
}

const common = `You are reviewing the code of card ${card} in the git repository in the current folder (a small synthetic project).
Read every file under src/ with shell commands. Report real defects: wrong results, security holes, data loss.
Give each a severity: high, medium or low. Do not edit any file.
A finding an earlier round reported that is fixed or disputed must not be reported again, unless its fix is incomplete;
then report it again and set repeats to the earlier finding's ID.
Each finding has: severity, title (one line), detail (what is wrong, a failing case, the fix), file, line, and optionally repeats.`;

function promptFor(arm, project, head, earlier) {
  if (arm === 'ledger') {
    return `${common}

This card's review memory is in the context-ledger MCP server: project "${project}", card "${card}".
First call code_review_brief with that project and card and read it: it lists every earlier finding with its status and notes.
After reviewing, call code_review_record once with project "${project}", card "${card}", reviewer "${reviewer}", headCommit "${head}" and your findings
(an empty list if you find nothing). Reply with only the round number code_review_record returned.`;
  }
  const lines = earlier.map(finding => {
    const place = finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : '';
    const last = finding.history?.at(-1);
    const status = last ? `${last.status}${last.commit ? ` in ${last.commit}` : ''}${last.note ? `. Note: ${last.note}` : ''}` : 'open';
    return `- ${finding.id} [${finding.severity}] ${finding.title}${place}: ${status}`;
  });
  return `${common}

Earlier rounds of this review (findings are named rN.M; use these IDs in repeats):
${lines.length ? lines.join('\n') : '(none: this is the first round)'}

Reply with only a JSON object and nothing else: {"findings": [ ... ]}, an empty list if you find nothing.`;
}

/** The findings of a prompt-arm reply, or null when there is no JSON object in it. */
function parseFindings(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(value.findings) ? value.findings : null;
  } catch {
    return null;
  }
}
const keepFields = finding => Object.fromEntries(['severity', 'title', 'detail', 'file', 'line', 'repeats']
  .filter(key => finding[key] !== undefined && finding[key] !== null).map(key => [key, finding[key]]));

/**
 * The earlier finding this one raises again, judged by identity, not by defect class: its
 * repeats field, or a title that overlaps an earlier title. Round 2 of the first run showed a
 * defect-class match counts new findings about fixed code (a symlink, a fix's own bug) as repeats.
 */
export function reRaises(finding, earlier) {
  // Only fixed and disputed findings count; an open one may be reported again (r2.5).
  const closed = earlier.filter(other => other.status === 'fixed' || other.status === 'disputed');
  if (finding.repeats) return closed.find(other => other.id === finding.repeats) ?? null;
  const words = titleWords(finding.title);
  return closed.find(other => {
    const { shared, score } = overlap(words, titleWords(other.title));
    return shared >= 3 && score >= 0.5;
  }) ?? null;
}

/**
 * The run's folder, synthetic repository and database, all absolute (see r2.2 above). The arm
 * and label must be short slugs, and both paths must stay directly inside the folder, since the
 * repository is deleted recursively before a run (Codex CR1 round 8, r8.1: a label of
 * x/../../../important pointed the delete outside the folder).
 */
export function scratchPaths(value, arm, label) {
  for (const [name, part] of [['arm', arm], ['label', label]]) {
    if (typeof part !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(part) || part.length > 32) {
      throw new Error(`--${name} must be a slug of at most 32 lowercase letters, digits and single hyphens`);
    }
  }
  const out = resolve(value);
  const paths = { out, repo: join(out, `repo-${arm}-${label}`), database: join(out, `ledger-${arm}-${label}.sqlite`) };
  if (dirname(paths.repo) !== out || dirname(paths.database) !== out) throw new Error('The run paths must stay inside --out');
  return paths;
}

/** A round's findings as the report records them: planted defect, re-raise, and whether a person must adjudicate. */
export function scoreFindings(found, earlier) {
  return found.map(finding => {
    const again = reRaises(finding, earlier);
    return { id: finding.id, severity: finding.severity, title: finding.title, file: finding.file, defect: defectOf(finding),
      adjudicate: needsAdjudication(finding), reRaises: again ? { id: again.id, status: again.status } : null, repeats: finding.repeats };
  });
}

/**
 * The author's turn: fix what was found, dispute the rest, and leave findings that need a person
 * open (r12.1). fix(change) applies a fixture change, commit() commits it and returns the commit,
 * and resolve(body) records a resolution. Returns the IDs held for adjudication.
 */
export async function authorTurn(findings, state, { fix, commit, resolve: record }) {
  const fixedNow = [];
  const held = [];
  for (const { finding, action, change, next, note } of authorPlan(findings, state)) {
    if (action === 'hold') {
      finding.resolution = 'held';
      held.push(finding.id);
    } else if (action === 'fix' || action === 'same') {
      if (action === 'fix') {
        fix(change);
        state.set(finding.defect, next);
      }
      fixedNow.push(finding);
    } else {
      finding.resolution = 'disputed';
      await record({ finding: finding.id, status: 'disputed', note, by: 'author-script' });
    }
  }
  if (fixedNow.length) {
    const sha = commit();
    for (const finding of fixedNow) {
      finding.resolution = 'fixed';
      await record({ finding: finding.id, status: 'fixed', commit: sha, note: `Fixed in ${sha}.`, by: 'author-script' });
    }
  }
  return held;
}

/** The codexReview options of a round: the prompt arm runs without the ledger's MCP server (Codex CR1 round 1, r1.6). */
export const codexOptions = ({ arm, repo, prompt, port, database, lean }) => ({ cwd: repo, prompt, port, database, ledger: arm === 'ledger', lean });

async function main() {
  const arm = option('arm');
  if (!['prompt', 'ledger'].includes(arm)) throw new Error('--arm must be prompt or ledger');
  if (!option('out')) throw new Error('--out <dir> is required');
  const rounds = Number(option('rounds', '3'));
  const label = option('label', 'a');
  // Absolute: the adapter runs inside the synthetic repository and resolves the database's
  // token file from there (Codex CR1 round 2, r2.2).
  const { out, repo, database } = scratchPaths(option('out'), arm, label);
  // --lean offers Codex only the three code-review tools (eval 3, second run).
  const lean = process.argv.includes('--lean');
  const project = `synth-${arm}-${label}`;
  mkdirSync(out, { recursive: true });
  makeRepository(repo);
  rmSync(database, { force: true });
  const ledger = await startLedger(database);
  const state = new Map(defects.map(defect => [defect.id, 'planted']));
  const report = { arm, label, lean, card, project, rounds: [] };
  try {
    for (let number = 1; number <= rounds; number += 1) {
      const head = git(repo, 'rev-parse', 'HEAD');
      const before = (await ledger.call(`/api/code-reviews?project=${project}&card=${card}`)).thread;
      const prompt = promptFor(arm, project, head, before.findings);
      const started = Date.now();
      const run = await codexReview(codexOptions({ arm, repo, prompt, port: ledger.port, database, lean }));
      const entry = { round: number, head, promptCharacters: prompt.length, seconds: Math.round((Date.now() - started) / 1000),
        usage: run.usage, exitCode: run.code, toolCalls: run.toolCalls.map(call => `${call.tool}${call.ok ? '' : ' (failed)'}`) };
      writeFileSync(join(out, `events-${arm}-${label}-r${number}.jsonl`), run.events.map(event => JSON.stringify(event)).join('\n'));
      let after = (await ledger.call(`/api/code-reviews?project=${project}&card=${card}`)).thread;
      if (arm === 'prompt') {
        const findings = parseFindings(run.final);
        entry.parsed = findings !== null;
        if (findings !== null) {
          await ledger.call('/api/code-reviews/rounds', { project, card, reviewer, headCommit: head, findings: findings.map(keepFields) });
          after = (await ledger.call(`/api/code-reviews?project=${project}&card=${card}`)).thread;
        }
      }
      // One new round for this head commit and reviewer, or the trial is invalid and stops: a round
      // recorded for a stale head would be credited to code it did not review (Codex CR1 round 3, r3.3).
      entry.recorded = newRoundOf(before, after, { headCommit: head, reviewer }) !== null;
      if (!entry.recorded) {
        Object.assign(entry, { invalid: true, findings: [] });
        report.rounds.push(entry);
        writeFileSync(join(out, `report-${arm}-${label}.json`), JSON.stringify(report, null, 2));
        console.log(`${arm} ${label} round ${number}: no round recorded for ${head}; the trial is invalid.`);
        break;
      }
      const found = after.findings.filter(finding => finding.round === after.rounds.at(-1).round);
      entry.findings = scoreFindings(found, before.findings);
      entry.held = await authorTurn(entry.findings, state, {
        fix: change => applyFix(repo, change),
        commit: () => {
          git(repo, '-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', 'commit', '-q', '-am', `Fix round ${number} findings`);
          return git(repo, 'rev-parse', '--short', 'HEAD');
        },
        resolve: body => ledger.call('/api/code-reviews/resolutions', { project, card, ...body }),
      });
      if (entry.held.length) console.log(`${arm} ${label} round ${number}: held for a person to adjudicate: ${entry.held.join(', ')}`);
      entry.defectsAfter = Object.fromEntries(state);
      report.rounds.push(entry);
      console.log(`${arm} ${label} round ${number}: ${entry.findings.length} findings, ${entry.findings.filter(f => f.defect).length} on planted defects, ` +
        `${entry.findings.filter(f => f.reRaises).length} re-raised, prompt ${entry.promptCharacters} chars, input ${run.usage.input} tokens, tools ${entry.toolCalls.join(', ') || 'none'}`);
      writeFileSync(join(out, `report-${arm}-${label}.json`), JSON.stringify(report, null, 2));
      const serious = entry.findings.filter(finding => finding.severity !== 'low').length;
      if (entry.recorded && serious === 0) break;
    }
  } finally {
    await ledger.stop();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
