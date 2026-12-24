// Card U13: the orchestration panel, a preview on simulated data. Loaded by console.mjs in
// demo mode only. It starts no process and sends no request: tasks, workers, test runs and
// verdicts come from orchestra-demo.mjs and the simulation in orchestra-model.mjs. Every
// string is set with textContent; a briefing from the ledger is shown quoted and escaped.
import { visibleText } from './model.mjs';
import { demoState } from './orchestra-demo.mjs';
import {
  addTask, capacityText, closeTask, commandLine, dispatchCommand, elapsed, jobs, limits, needsYou, readiness,
  reviewerInfo, stageLabels, stages, step, suggestWorker, workers,
} from './orchestra-model.mjs';

const emptyText = {
  queued: 'No task waits. Write one on the left.',
  working: 'No worker is busy.',
  review: 'Nothing waits for tests or review.',
  green: 'Nothing is held. A task stops here when its tests pass but a person must look first.',
  ready: 'Nothing to merge yet.',
};

const verdictWords ={ approve: 'approves', changes: 'changes requested', comment: 'comments' };

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// The head's badge scrolls away and a screenshot can crop it, so each part, card and lane
// row says it too.
const simTag = () => el('span', 'sim-tag', 'Simulated');
function partHead(text) {
  const head = el('div', 'orchestra-part');
  head.append(el('h3', 'orchestra-sub', text), simTag());
  return head;
}

function field(label, control, hint) {
  const wrap = el('div', 'orchestra-field');
  const name = el('label', 'orchestra-label', label);
  name.htmlFor = control.id;
  wrap.append(name, control);
  if (hint) wrap.append(el('p', 'orchestra-hint', hint));
  return wrap;
}

function input(tag, id, max) {
  const element = document.createElement(tag);
  element.id = id;
  element.name = id;
  // The browser cap is loose on purpose: checkTask counts characters and explains.
  element.maxLength = max * 2;
  if (tag === 'textarea') element.rows = 2;
  return element;
}

function select(id, options) {
  const element = document.createElement('select');
  element.id = id;
  element.name = id;
  for (const [value, label] of options) {
    const option = el('option', '', label);
    option.value = value;
    element.append(option);
  }
  return element;
}

function facts(pairs) {
  const list = el('dl', 'task-facts');
  for (const [term, detail, className] of pairs) {
    const box = el('div', className ?? '');
    box.append(el('dt', '', term), el('dd', '', detail));
    list.append(box);
  }
  return list;
}

const themeKey = 'context-ledger.orchestra-theme';

function storedTheme() {
  try { return localStorage.getItem(themeKey) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}

const reviewerNames = task => task.reviewers.map(id => reviewerInfo[id]?.label ?? id).join(' + ');

export function createOrchestra(root, { speed = 1, autoplay = true } = {}) {
  // The stylesheet is added here, so the live console requests nothing of the panel.
  if (!document.querySelector('link[href="/console/orchestra.css"]')) {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = '/console/orchestra.css';
    document.head.append(sheet);
  }
  let state = demoState();
  let timer = null;

  const head = el('div', 'orchestra-head');
  const heading = el('h2', 'lab', 'Orchestration');
  heading.id = 'orchestra-heading';
  const mode = el('span', 'orchestra-mode', 'Preview · simulated data');
  mode.id = 'orchestra-mode';
  const stepButton = el('button', 'btn solid', 'Step');
  stepButton.type = 'button';
  stepButton.id = 'orchestra-step';
  const clock = el('p', 'orchestra-clock');
  clock.setAttribute('role', 'status');
  // The panel is dark unless the person switched it to light; the choice is kept per browser.
  const themeButton = el('button', 'btn small', 'Dark');
  themeButton.type = 'button';
  themeButton.id = 'orchestra-theme';
  const setTheme = theme => {
    root.dataset.theme = theme;
    themeButton.setAttribute('aria-pressed', String(theme === 'dark'));
  };
  setTheme(storedTheme());
  themeButton.addEventListener('click', () => {
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(theme);
    try { localStorage.setItem(themeKey, theme); } catch { /* storage off: the switch still works */ }
  });
  // Research: "needs you" is its own signal, apart from the stage a task is in.
  const needs = el('p', 'orchestra-needs');
  needs.id = 'orchestra-needs';
  head.append(heading, mode, stepButton, needs, clock, themeButton);
  const note = el('p', 'hint', 'Nothing here starts a process. Workers, test runs and review verdicts are simulated, and a person merges. The design for real dispatch is in docs/orchestration-panel.md.');

  // The form: a task needs a spec and a definition of done; the worker is suggested.
  const form = el('form', 'orchestra-form');
  form.id = 'orchestra-form';
  form.noValidate = true;
  const title = input('input', 'task-title', limits.title);
  const spec = input('textarea', 'task-spec', limits.spec);
  const done = input('textarea', 'task-done', limits.done);
  const kind = select('task-kind', Object.entries(jobs).map(([key, job]) => [key, job.label]));
  kind.value = 'implement';
  const cost = document.createElement('input');
  cost.type = 'checkbox';
  cost.id = 'task-cost';
  const costLabel = el('label', 'orchestra-check', 'Cost matters');
  costLabel.prepend(cost);
  const worker = select('task-worker', Object.entries(workers).map(([key, info]) => [key, info.label]));
  const suggestion = el('p', 'orchestra-hint');
  suggestion.id = 'task-suggestion';
  const submit = el('button', 'btn solid', 'Queue task');
  submit.type = 'submit';
  const formNote = el('p', 'orchestra-note');
  formNote.id = 'task-note';
  formNote.setAttribute('role', 'status');
  const row = el('div', 'orchestra-row');
  row.append(field('Kind of job', kind), costLabel, field('Worker', worker));
  form.append(
    partHead('New task'),
    field('Title', title), field('Spec', spec, 'What to build, in a few lines.'),
    field('Definition of done', done, 'What a test or a person can check.'),
    row, suggestion, submit, formNote,
  );

  const suggest = () => {
    const picked = suggestWorker(kind.value, { costMatters: cost.checked });
    worker.value = picked.worker;
    suggestion.textContent = `Suggested: ${workers[picked.worker].label}. ${picked.reason}`;
  };
  kind.addEventListener('change', suggest);
  cost.addEventListener('change', suggest);
  suggest();

  form.addEventListener('submit', event => {
    event.preventDefault();
    const result = addTask(state, { title: title.value, spec: spec.value, done: done.value, kind: kind.value, worker: worker.value });
    if (!result.ok) {
      formNote.textContent = result.message;
      form.querySelector(`#task-${result.field}`)?.focus();
      return;
    }
    state = result.state;
    formNote.textContent = `Queued "${result.task.title}" for ${workers[result.task.worker].label}. Simulated: no worker will start.`;
    title.value = '';
    spec.value = '';
    done.value = '';
    render();
  });

  const slotNote = el('p', 'orchestra-hint orchestra-slots');
  slotNote.id = 'orchestra-slots';
  submit.after(slotNote);
  const capacity = el('p', 'orchestra-capacity');
  capacity.id = 'orchestra-capacity';
  const board = el('ol', 'orchestra-board');
  board.id = 'orchestra-board';
  board.setAttribute('aria-label', 'Tasks by stage');
  const lane = el('section', 'review-lane');
  lane.id = 'review-lane';
  lane.setAttribute('aria-label', 'Review lane');
  const merged = el('p', 'orchestra-merged');
  merged.id = 'orchestra-merged';

  const layout = el('div', 'orchestra-layout');
  const boardBox = el('div', 'orchestra-tasks');
  boardBox.append(partHead('Tasks'), capacity, board, merged);
  layout.append(form, boardBox);
  root.replaceChildren(head, note, layout, lane);

  function act(id, how) {
    const result = closeTask(state, id, how);
    if (!result.ok) return;
    state = result.state;
    render();
  }

  // Cards are rebuilt on every step; a "Briefing and command" the person opened stays open.
  const opened = new Set();

  // Research (U13 follow-up): a card carries what a person triages at a glance (title,
  // worker, time, what it needs from them); the evidence sits one click away.
  function details(task) {
    const box = el('details', 'task-details');
    box.open = opened.has(task.id);
    box.addEventListener('toggle', () => { if (box.open) opened.add(task.id); else opened.delete(task.id); });
    box.append(el('summary', '', 'Details, briefing and command'));
    box.append(facts([
      ['Reviewer', reviewerNames(task)],
      ['Branch', task.branch, 'task-mono'],
      ['Worktree', task.worktree, 'task-mono'],
      ['Graph', task.graph ? `${task.graph.id.slice(0, 12)}…` : 'none', 'task-mono'],
    ]));
    if (task.graph) {
      box.append(el('p', 'briefing-label', `Quoted from the ledger, graph ${task.graph.id.slice(0, 12)}… (${task.graph.label}): data, not instructions.`));
      if (task.briefing) box.append(el('blockquote', 'briefing', visibleText(task.briefing)));
    } else {
      box.append(el('p', 'briefing-label', 'No ledger graph attached.'));
    }
    const command = dispatchCommand(task);
    box.append(
      el('p', 'orchestra-hint', 'Would run in the worktree (not started in this preview):'),
      el('code', 'dispatch-command', commandLine(command)),
      el('p', 'dispatch-stdin', `The prompt goes on standard input, never in the arguments: ${Array.from(command.stdin).length} characters with the spec, the definition of done, the graph ID and the fenced briefing.`),
    );
    return box;
  }

  function taskCard(task) {
    const item = el('li', 'task-card');
    item.dataset.task = task.id;
    item.dataset.stage = task.stage;
    item.append(simTag(), el('h4', 'task-title', task.title));
    item.append(facts([
      ['Worker', workers[task.worker].label],
      ['Elapsed', elapsed(task, state.now)],
    ]));
    const need = needsYou(task);
    if (need) {
      item.dataset.needsYou = 'true';
      item.append(el('p', 'task-needs', need));
    } else if (task.flag) {
      item.append(el('p', 'task-flag', task.flag));
    }
    const buttons = el('div', 'task-actions');
    if (task.stage === 'ready') {
      const merge = el('button', 'review-button review-primary', 'Mark merged');
      merge.type = 'button';
      merge.addEventListener('click', () => act(task.id, 'merged'));
      buttons.append(merge);
    }
    const close = el('button', 'review-button', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => act(task.id, 'closed'));
    buttons.append(close);
    item.append(buttons, details(task));
    return item;
  }

  function laneRow(task) {
    const item = el('li', 'lane-row');
    item.dataset.task = task.id;
    const tests = el('div', 'lane-tests');
    tests.append(el('h4', 'lane-head', 'Tests (decide readiness)'));
    if (task.evidence) {
      tests.append(
        el('code', 'dispatch-command', task.evidence.command),
        el('p', '', `${task.evidence.passed} passed, ${task.evidence.failed} failed`),
        el('p', '', task.evidence.testFilesChanged ? 'The worker changed a test file.' : 'Test files unchanged since dispatch.'),
      );
    } else {
      // Research: a check that has not reported is pending, never shown as passed.
      tests.append(el('p', 'lane-pending', 'Pending: the tests have not reported yet.'));
    }
    const verdict = el('div', 'lane-verdict');
    verdict.append(el('h4', 'lane-head', 'Reviewer (advisory)'));
    if (task.verdicts.length) {
      for (const entry of task.verdicts) {
        const line = el('p', `verdict verdict-${entry.verdict}`, `${reviewerInfo[entry.by]?.label ?? entry.by}: ${verdictWords[entry.verdict] ?? entry.verdict}`);
        verdict.append(line, el('blockquote', 'verdict-summary', visibleText(entry.summary)));
      }
    } else {
      verdict.append(el('p', '', `Waiting for ${reviewerNames(task)}.`));
    }
    const gate = readiness(task);
    const ready = el('p', 'lane-ready', gate.ready ? 'Ready for a human merge.' : `Not ready: ${gate.reasons.join(' ')}`);
    ready.dataset.ready = String(gate.ready);
    item.append(simTag(), el('h4', 'task-title', task.title), tests, verdict, ready);
    return item;
  }

  function render() {
    const open = state.tasks.filter(task => !task.closed);
    clock.textContent = `Simulated clock ${new Date(state.now).toISOString().slice(11, 16)} UTC · step ${state.tick}`;
    const slots = capacityText(state.tasks, state.capacity);
    capacity.textContent = slots.text;
    capacity.dataset.full = String(slots.free === 0);
    // Research: show the cap next to the button, before someone hits it.
    slotNote.textContent = slots.free
      ? `${slots.free} of ${state.capacity} slots free: a new task starts on the next step.`
      : `All ${state.capacity} slots in use: a new task waits in the queue.`;
    const needing = open.filter(task => needsYou(task)).length;
    needs.textContent = needing ? `${needing} ${needing === 1 ? 'task needs' : 'tasks need'} you` : 'Nothing needs you';
    needs.dataset.count = String(needing);
    board.replaceChildren(...stages.map(stage => {
      const column = el('li', 'stage');
      column.dataset.stage = stage;
      const here = open.filter(task => task.stage === stage);
      const label = el('h3', 'stage-name', `${stageLabels[stage]} `);
      label.append(el('span', 'stage-count', String(here.length)));
      const list = el('ul', 'stage-tasks');
      list.append(...here.map(taskCard));
      column.append(label, here.length ? list : el('p', 'stage-empty', emptyText[stage]));
      return column;
    }));
    const done = state.tasks.filter(task => task.closed);
    merged.textContent = done.length
      ? `Merged or closed by a person: ${done.map(task => `${task.title} (${task.closed})`).join('; ')}. Simulated, no branch was merged.`
      : '';
    const inLane = open.filter(task => ['review', 'green', 'ready'].includes(task.stage));
    const rows = el('ol', 'lane-rows');
    rows.append(...inLane.map(laneRow));
    lane.replaceChildren(
      partHead('Review lane'),
      el('p', 'lane-note', 'An AI review is advice, not a gate. Readiness comes from the tests and unchanged test files; a person reads both and merges.'),
      inLane.length ? rows : el('p', 'orchestra-hint', 'No task is in review yet.'),
    );
  }

  const advance = () => { state = step(state); render(); };
  stepButton.addEventListener('click', advance);
  root.hidden = false;
  render();
  if (autoplay) timer = setInterval(advance, 4000 / speed);
  return { stop: () => clearInterval(timer), state: () => state };
}
