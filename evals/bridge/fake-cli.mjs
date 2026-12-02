// X1: a stand-in for the claude and codex CLIs in tests. It reads the message on stdin,
// answers every question id with the latest log line that shares the most words with the
// question (or "unknown"), and reports usage proportional to the input, in the same shape
// as the real CLI. It never calls a model. Usage: node fake-cli.mjs claude|codex [--limit-file <path>] [args...]
import { existsSync } from 'node:fs';

const kind = process.argv[2];
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const words = s => new Set(s.toLowerCase().match(/[a-z0-9-]+/g) ?? []);
  const log = [...input.matchAll(/^L\d+ \[\w+\] (.*)$/gm)].map(m => m[1]);
  const answers = {};
  for (const [, id, question] of input.matchAll(/^(q\d+): (.*)$/gm)) {
    const q = words(question);
    let best = null;
    let bestScore = 2;
    log.forEach(line => {
      const score = [...words(line)].filter(w => q.has(w)).length;
      if (score >= bestScore) { best = line; bestScore = score; }
    });
    answers[id] = best ?? 'unknown';
  }
  // A memory writer gets the log as "Work log:"; it answers with one fact record per log line.
  const memory = input.includes('Work log:\n')
    ? [...input.matchAll(/^L(\d+) (.*)$/gm)].map(([, n, text]) => JSON.stringify({ entity: 'log', attribute: `L${n}`,
      value: text, scope: 'none', status: 'current', history: [], source: [`L${n}`] })).join('\n')
    : null;
  // `--limit-file <path>`: while that file exists, answer with a usage-limit notice instead (with usage
  // reported, as the real CLI does), so tests can reach the limit and resume paths.
  const flag = process.argv.indexOf('--limit-file');
  const limited = flag > 0 && existsSync(process.argv[flag + 1]);
  const reply = limited ? 'You’ve hit your usage limit. Try again later.' : memory ?? JSON.stringify(answers);
  const tokens = Math.ceil(input.length / 4);
  if (kind === 'claude') {
    const overhead = 1000;
    process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: reply, duration_api_ms: 5,
      total_cost_usd: (tokens + overhead) * 10 / 1e6, usage: { input_tokens: 2, cache_creation_input_tokens: tokens + overhead,
        cache_read_input_tokens: 0, output_tokens: 20 } }));
  } else {
    const overhead = 25000;
    process.stdout.write([
      JSON.stringify({ type: 'thread.started' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: tokens + overhead, cached_input_tokens: 15000, output_tokens: 20, reasoning_output_tokens: 5 } }),
    ].join('\n') + '\n');
  }
});
