// Markdown tables from results.json for the report (section 1c).
import { readFileSync } from 'node:fs';
const r = JSON.parse(readFileSync(process.argv[2] ?? 'results.json', 'utf8'));
const f = x => (x == null ? '–' : typeof x === 'number' ? x.toFixed(3) : String(x));
const row = cells => `| ${cells.map(f).join(' | ')} |`;

console.log('IN-SAMPLE (tau 0.7)');
console.log('| Arm | One-way right | Duplicates | Wrong overwrites | One-way reader strict | Two-way reader strict (sender wins) | Two-way reader strict (history policy) | Two-way sent |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
const fx = r.fixes_in_sample.filter(x => x.tau === 0.7);
for (const arm of [...new Set(fx.map(x => x.arm))]) {
  const one = fx.find(x => x.arm === arm && x.test === 'one_way');
  const ts = fx.find(x => x.arm === arm && x.test === 'two_way' && x.policy === 'sender');
  const th = fx.find(x => x.arm === arm && x.test === 'two_way' && x.policy === 'history');
  console.log(row([arm, one.right, one.duplicate, one.wrong_overwrite, one.reader_strict, ts.reader_strict, th.reader_strict, th.delta]));
}
console.log('\nFAIR SPLIT');
console.log('| Split | Embedding / verifier | Arm | tau tuned on dev | best tau in hindsight | Right | Duplicates | Wrong overwrites | One-way reader strict | Two-way reader strict | Two-way reader history | Two-way sent | Verifier checks |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const x of r.fair_split) {
  console.log(row([x.split, x.model, x.arm, x.tuned_tau, x.oracle_tau, x.right, x.duplicate, x.wrong_overwrite, x.reader_strict,
    x.two_way_reader_strict, x.two_way_reader_history, x.two_way_delta, x.verifier_checks ?? x.llm_new_calls]));
}
console.log('\nelapsed', r.elapsed);
