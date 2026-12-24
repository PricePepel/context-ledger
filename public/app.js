const agentNames = { claude: 'Claude Code', codex: 'Codex' };
const maxImportBytes = 8 * 1024 * 1024;
const importForm = document.querySelector('#import-form');
const sourceAgent = document.querySelector('#source-agent');
const transcriptFile = document.querySelector('#transcript-file');
const importButton = importForm.querySelector('button[type="submit"]');
const importStatus = document.querySelector('#import-status');
const searchForm = document.querySelector('#search-form');
const searchQuery = document.querySelector('#search-query');
const filterAgent = document.querySelector('#filter-agent');
const searchStatus = document.querySelector('#search-status');
const searchResults = document.querySelector('#search-results');
const readerHeading = document.querySelector('#reader-heading');
const readerSource = document.querySelector('#reader-source');
const readerStatus = document.querySelector('#reader-status');
const readerMessages = document.querySelector('#reader-messages');
const readerDelete = document.querySelector('#reader-delete');

let searchRequest;
let readerRequest;
let selectedId;

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function renderRows(container, entries, createRow) {
  const fragment = document.createDocumentFragment();
  for (const entry of entries) fragment.append(createRow(entry));
  container.replaceChildren(fragment);
}

// P1f: every API request carries the sign-in session from session.js; a 401 means the
// ledger no longer knows it (a restart, or 12 hours), so it is forgotten.
async function request(path, options = {}) {
  const headers = ledgerSession.headers(options.headers);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401) await ledgerSession.forget(headers);
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || `Request failed (${response.status}).`), { status: response.status });
  return body;
}

function renderSelection() {
  for (const button of searchResults.querySelectorAll('button')) {
    if (button.dataset.session === selectedId) {
      button.setAttribute('aria-current', 'true');
    } else {
      button.removeAttribute('aria-current');
    }
  }
}

function resultRow(session) {
  const item = document.createElement('li');
  const button = textElement('button', session.title, 'result-button');
  button.type = 'button';
  button.dataset.session = session.id;
  button.addEventListener('click', () => openTranscript(session.id, true));
  const count = `${session.messageCount} ${session.messageCount === 1 ? 'message' : 'messages'}`;
  // Card R1: a session received from another machine holds only the lines a graph cites.
  const kind = session.excerpts === true ? ' · excerpts' : '';
  item.append(button, textElement('p', `${agentNames[session.provider]} · ${count}${kind}`, 'result-meta'));
  return item;
}

async function search() {
  searchRequest?.abort();
  searchRequest = new AbortController();
  const { signal } = searchRequest;
  const params = new URLSearchParams();
  const query = searchQuery.value.trim();
  if (query) params.set('q', query);
  if (filterAgent.value) params.set('provider', filterAgent.value);

  searchStatus.textContent = 'Searching the archive…';
  searchResults.replaceChildren();
  try {
    const { sessions } = await request(`/api/sessions?${params}`, { signal });
    if (signal.aborted) return;
    renderRows(searchResults, sessions, resultRow);
    renderSelection();
    searchStatus.textContent = sessions.length
      ? `${sessions.length} ${sessions.length === 1 ? 'transcript' : 'transcripts'}`
      : query || filterAgent.value ? 'No matching transcripts.' : 'The archive is empty. Add a transcript above: Claude Code keeps each session as a .jsonl file under .claude/projects in your home folder, and Codex under .codex/sessions, as .jsonl or .jsonl.zst.';
  } catch (error) {
    if (!signal.aborted) searchStatus.textContent = `Search failed. ${error.message}`;
  }
}

// Card I3: a message between two Codex agents shows who sent it to whom.
// Paths are shown with control and format characters escaped, so they cannot reorder or hide text.
const pathLabel = path => path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character => [...Array(character.length).keys()]
  .map(index => '\\u' + character.charCodeAt(index).toString(16).padStart(4, '0')).join(''));

function speaker(message) {
  if (message.role === 'agent') return `Agent ${pathLabel(message.author)} to ${pathLabel(message.recipient)}`;
  return message.role === 'user' ? 'User' : 'Assistant';
}

function messageRow(message) {
  const item = document.createElement('li');
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  meta.append(
    textElement('span', speaker(message)),
    textElement('span', `Line ${message.line}`, 'line-number'),
  );
  item.append(meta, textElement('p', message.text, 'message-text'));
  return item;
}

async function openTranscript(id, focusHeading = false) {
  readerRequest?.abort();
  readerRequest = new AbortController();
  const { signal } = readerRequest;
  selectedId = id;
  renderSelection();
  readerDelete.hidden = true;
  readerHeading.textContent = 'Opening transcript';
  readerSource.textContent = '';
  readerMessages.replaceChildren();
  readerStatus.textContent = 'Loading messages…';

  try {
    const { session } = await request(`/api/sessions/${encodeURIComponent(id)}`, { signal });
    if (signal.aborted) return;
    readerHeading.textContent = session.title;
    readerSource.textContent = `${agentNames[session.provider]} · ${session.source}`
      + (session.excerpts === true ? ' · excerpts received from another machine' : '');
    renderRows(readerMessages, session.messages, messageRow);
    readerStatus.textContent = '';
    readerDelete.hidden = false;
    if (focusHeading) readerHeading.focus();
  } catch (error) {
    if (signal.aborted) return;
    selectedId = undefined;
    renderSelection();
    readerHeading.textContent = 'Unable to open transcript';
    readerStatus.textContent = error.message;
  }
}

// Card I2: a partial import says so, with what was kept and which lines were skipped.
function importNote(session, skipped) {
  if (!skipped?.count) return `Imported ${session.source}.`;
  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  const which = skipped.lines.length < skipped.count ? `, first ${skipped.lines.join(', ')}` : ` (${skipped.lines.join(', ')})`;
  return `Partially imported ${session.source}: kept ${plural(session.messageCount, 'message')}, `
    + `skipped ${plural(skipped.count, 'unreadable line')}${which}. Messages on those lines are missing.`;
}

// Deleting asks first, with fixed text: transcript text never goes into the dialog.
readerDelete.addEventListener('click', async () => {
  const id = selectedId;
  if (!id || readerDelete.disabled) return;
  if (!window.confirm('Delete this transcript from the ledger? This cannot be undone.')) return;
  readerDelete.disabled = true;
  readerStatus.textContent = 'Deleting transcript…';
  try {
    await request(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    // The person may have opened another transcript while the delete was in flight.
    if (selectedId === id) {
      readerRequest?.abort();
      selectedId = undefined;
      readerDelete.hidden = true;
      readerHeading.textContent = 'No transcript selected';
      readerSource.textContent = '';
      readerMessages.replaceChildren();
      readerStatus.textContent = 'Transcript deleted.';
    }
    await search();
  } catch (error) {
    if (selectedId === id) readerStatus.textContent = `Delete failed. ${error.message}`;
  } finally {
    readerDelete.disabled = false;
  }
});

importForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = transcriptFile.files[0];
  if (!file || importButton.disabled) return;
  const provider = sourceAgent.value;
  const tooLarge = () => "Import failed. This import is over the browser's 8 MiB limit; import it with: npm run ledger -- import --provider "
    + `${provider} <file>`;
  if (file.size >= maxImportBytes) {
    importStatus.textContent = tooLarge();
    return;
  }
  const readerAtImport = readerRequest;
  importButton.disabled = true;
  importStatus.textContent = 'Importing transcript…';

  try {
    const body = JSON.stringify({ provider, source: file.name, ...await transcriptContent(file) });
    // A file under 8 MiB can still make a larger request once it is quoted as JSON or, for a
    // compressed one, as base64 (card I4). The server refuses that unread: a failed fetch.
    if (new Blob([body]).size > maxImportBytes) {
      importStatus.textContent = tooLarge();
      return;
    }
    const { session, skipped } = await request('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (transcriptFile.files[0] === file) transcriptFile.value = '';
    importStatus.textContent = importNote(session, skipped);
    const refresh = search();
    if (readerRequest === readerAtImport) await openTranscript(session.id);
    await refresh;
  } catch (error) {
    importStatus.textContent = error.status === 413 ? tooLarge() : `Import failed. ${error.message}`;
  } finally {
    importButton.disabled = false;
  }
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void search();
});
filterAgent.addEventListener('change', search);
void search();

const roomForm = document.querySelector('#room-form');
const roomGraphA = document.querySelector('#room-graph-a');
const roomGraphB = document.querySelector('#room-graph-b');
const roomStatus = document.querySelector('#room-status');
const roomView = document.querySelector('#room-view');
const roomParties = document.querySelector('#room-parties');
const roomUpdates = document.querySelector('#room-updates');
const roomProposals = document.querySelector('#room-proposals');
const roomAgreed = document.querySelector('#room-agreed');
const linkVerbs = { matches: 'matches', conflicts: 'conflicts with', answers: 'answers' };
const roomSubmit = roomForm.querySelector('button[type="submit"]');
let currentRoomId;
let deciding = false;
let openingRoom = false;
// Bumped whenever the person asks for a room view. A response that arrives after a
// newer request is stale and must not replace the room now on screen.
let roomGeneration = 0;

// Labels come from the other party's agent. Each sits in its own <bdi> so bidi text
// cannot reorder the words around it, and never as markup.
function labelElement(text) {
  const label = textElement('bdi', text, 'node-label');
  label.dir = 'auto';
  return label;
}

function proposalSentence(proposal, tag = 'p') {
  const sentence = document.createElement(tag);
  sentence.className = 'proposal-text';
  const side = endpoint => [`${endpoint.party} · ${endpoint.kind} “`, labelElement(endpoint.label), '”'];
  sentence.append(...side(proposal.from), ` ${linkVerbs[proposal.type]} `, ...side(proposal.to));
  return sentence;
}

function partyColumn(party) {
  const column = document.createElement('section');
  column.className = 'party';
  column.setAttribute('aria-label', `Party ${party.party}`);
  column.append(textElement('h3', party.party), textElement('p', `Graph ${party.graphId.slice(0, 12)}…`, 'result-meta'));
  const list = document.createElement('ul');
  list.className = 'party-nodes';
  renderRows(list, party.nodes, node => {
    const item = document.createElement('li');
    // Card G7: quoted or inferred, from the cited lines; nothing for a graph stored before G7.
    const detail = [node.kind, node.grounding, node.status, node.to && `to ${node.to}`].filter(Boolean).join(' · ');
    if (node.grounding) item.dataset.grounding = node.grounding;
    item.append(textElement('span', detail, 'node-kind'), labelElement(node.label));
    return item;
  });
  column.append(list);
  return column;
}

function proposalRow(proposal, parties, takesChoices = true) {
  const item = document.createElement('li');
  item.dataset.proposal = proposal.id;
  item.dataset.state = proposal.state;
  item.append(proposalSentence(proposal), textElement('p', `State: ${proposal.state}`, 'proposal-state'));
  const actions = document.createElement('div');
  actions.className = 'proposal-actions';
  for (const party of parties) {
    const group = document.createElement('div');
    group.className = 'choice-group';
    const made = proposal.choices[party];
    group.append(textElement('span', `${party}: ${made ?? 'undecided'}${[Object.hasOwn(proposal.carry ?? {}, party) ? proposal.carry[party] : undefined].map(mark => (!mark ? '' : mark.outcome === 'carried' ? ' (carried over from the earlier room)' : mark.reason === 'disputed' ? ` (undecided again: the two machines disagreed on the earlier ${mark.choice})` : ` (undecided again: a linked node changed since the earlier ${mark.choice})`))[0]}${[Object.hasOwn(proposal.syncedChoices ?? {}, party) ? proposal.syncedChoices[party] : undefined].map(pulled => (!pulled ? '' : pulled === made ? ' (from another machine)' : ` (another machine says ${pulled})`))[0]}`, 'choice-made'));
    // Card P2a: a read-only room keeps its recorded choices and offers no buttons.
    for (const choice of takesChoices ? ['confirm', 'reject'] : []) {
      const button = textElement('button', `${choice === 'confirm' ? 'Confirm' : 'Reject'} as ${party}`, 'choice-button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(made === choice));
      button.dataset.party = party;
      button.dataset.choice = choice;
      button.disabled = deciding;
      button.addEventListener('click', () => decide(proposal.id, party, choice));
      group.append(button);
    }
    actions.append(group);
  }
  item.append(actions);
  return item;
}

const changeWords = [['added', 'added'], ['removed', 'removed'], ['changed', 'changed'], ['superseded', 'decision superseded', 'decisions superseded'],
  ['answered', 'question answered', 'questions answered'], ['opened', 'question opened', 'questions opened'],
  ['readyGained', 'action now ready', 'actions now ready'], ['readyLost', 'action no longer ready', 'actions no longer ready'],
  ['edges', 'edge changed', 'edges changed'], ['links', 'link changed', 'links changed']];

function changeSummary(counts) {
  const parts = changeWords.filter(([key]) => counts[key]).map(([key, one, many = one]) => `${counts[key]} ${counts[key] === 1 ? one : many}`);
  return parts.length ? parts.join(', ') : 'no node, edge or link changes';
}

/** Card G11: the labels that changed, from the diff of the two snapshots. */
async function fillUpdate(list, update, generation) {
  try {
    const { diff } = await request(`/api/graphs/${update.graphId}/diff?from=${update.fromGraphId}`);
    if (generation !== roomGeneration) return;
    // Each node once, with the first thing that happened to it.
    const seen = new Set();
    const rows = [
      ...diff.nodes.added.map(node => ['Added', node]),
      ...diff.nodes.removed.map(node => ['Removed', node]),
      ...diff.supersededDecisions.map(node => ['Superseded', node]),
      ...diff.answeredQuestions.map(node => ['Answered', node]),
      ...diff.readyActionsGained.map(node => ['Now ready', node]),
      ...diff.readyActionsLost.map(node => ['No longer ready', node]),
      ...diff.nodes.changed.map(node => ['Changed', node]),
    ].filter(([, node]) => !seen.has(node.id) && seen.add(node.id));
    renderRows(list, rows.slice(0, 12), ([what, node]) => {
      const item = document.createElement('li');
      item.append(`${what} ${node.kind}: `, labelElement(node.label));
      return item;
    });
  } catch {
    if (generation === roomGeneration) list.replaceChildren(textElement('li', 'The changes could not be loaded.', 'room-note'));
  }
}

function renderUpdates(room) {
  const updates = room.newerGraphs ?? [];
  const generation = roomGeneration;
  renderRows(roomUpdates, updates, update => {
    const box = document.createElement('section');
    box.className = 'room-update';
    box.setAttribute('aria-label', `Newer graph from ${update.party}`);
    // Party names are not verified: a graph from another transcript is shown, not offered.
    const who = update.sameSession ? `${update.party} has published a newer graph`
      : `A newer graph from another transcript uses the party name ${update.party}, which is not verified`;
    box.append(textElement('p', `${who} (${update.graphId.slice(0, 12)}…): ${changeSummary(update.counts)}. This room still shows the older one.`));
    const list = document.createElement('ul');
    box.append(list);
    const use = textElement('button', `Use ${update.party}'s newer graph`);
    use.type = 'button';
    use.addEventListener('click', () => {
      // Fill the form with the newer graph and the other party's graph; the person opens the room.
      const other = room.parties.find(party => party.graphId !== update.fromGraphId);
      roomGraphA.value = update.graphId;
      roomGraphB.value = other?.graphId ?? '';
      roomGraphA.focus();
    });
    if (update.sameSession) box.append(use);
    void fillUpdate(list, update, generation);
    return box;
  });
}

function renderRoom(room) {
  currentRoomId = room.id;
  renderUpdates(room);
  const parties = room.parties.map(party => party.party);
  renderRows(roomParties, room.parties, partyColumn);
  // A ledger from before P2a sends no takesChoices; its rooms take choices as before.
  const takesChoices = room.takesChoices !== false;
  renderRows(roomProposals, room.proposals, proposal => proposalRow(proposal, parties, takesChoices));
  if (!takesChoices) {
    roomProposals.prepend(textElement('li', "This room's graphs are not both in one known project, so it takes no choices. Open a room with two graphs from the same project.", 'room-note'));
  }
  const agreed = room.proposals.filter(proposal => proposal.state === 'agreed');
  renderRows(roomAgreed, agreed, proposal => proposalSentence(proposal, 'li'));
  if (!agreed.length) roomAgreed.append(textElement('li', 'Nothing agreed yet.', 'room-note'));
  if (!room.proposals.length) roomProposals.append(textElement('li', 'These graphs have no links to each other yet.', 'room-note'));
  roomView.hidden = false;
  roomStatus.textContent = `Room ${room.id.slice(0, 12)}… · ${room.proposals.length} ${room.proposals.length === 1 ? 'proposal' : 'proposals'}${room.carry ? ` · ${room.carry.carried} carried over, ${room.carry.reset} undecided again` : ''}`;
}

function closeRoom(message) {
  currentRoomId = undefined;
  roomView.hidden = true;
  if (location.hash.startsWith('#room=')) history.replaceState(null, '', location.pathname + location.search);
  roomStatus.textContent = message;
}

async function loadRoom(id) {
  const generation = ++roomGeneration;
  roomStatus.textContent = 'Opening room…';
  try {
    const { room } = await request(`/api/rooms/${encodeURIComponent(id)}`);
    if (generation === roomGeneration) renderRoom(room);
  } catch (error) {
    if (generation === roomGeneration) closeRoom(`Unable to open room. ${error.message}`);
  }
}

function setChoiceButtons(disabled) {
  for (const button of roomProposals.querySelectorAll('.choice-button')) button.disabled = disabled;
}

// One decision at a time: the buttons stay disabled until the server answers, so the
// last click a person makes is the one that is stored and shown.
async function decide(proposalId, party, choice) {
  if (deciding) return;
  deciding = true;
  setChoiceButtons(true);
  const roomId = currentRoomId;
  const generation = roomGeneration;
  let message;
  try {
    const { room } = await request(`/api/rooms/${roomId}/decisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposalId, party, choice }),
    });
    deciding = false;
    // The person may have opened another room while this decision was in flight.
    if (generation !== roomGeneration) return;
    renderRoom(room);
    message = `Recorded ${party}: ${choice}.`;
  } catch (error) {
    if (generation !== roomGeneration) return;
    message = `Decision failed. ${error.message}`;
  } finally {
    deciding = false;
    setChoiceButtons(false);
  }
  roomStatus.textContent = message;
  // Re-rendering replaced the clicked button; return keyboard focus to its successor.
  roomProposals.querySelector(`li[data-proposal="${proposalId}"] button[data-party="${party}"][data-choice="${choice}"]`)?.focus();
}

roomForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  // One open at a time: a second Enter while the first request is pending does nothing.
  if (openingRoom) return;
  openingRoom = true;
  roomSubmit.disabled = true;
  const generation = ++roomGeneration;
  roomStatus.textContent = 'Opening room…';
  try {
    const { room } = await request('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ graphIds: [roomGraphA.value.trim(), roomGraphB.value.trim()] }),
    });
    if (generation !== roomGeneration) return;
    history.replaceState(null, '', `#room=${room.id}`);
    renderRoom(room);
  } catch (error) {
    if (generation === roomGeneration) closeRoom(`Unable to open room. ${error.message}`);
  } finally {
    openingRoom = false;
    roomSubmit.disabled = false;
  }
});

const hashRoom = location.hash.match(/^#room=([a-f0-9]{64})$/u)?.[1];
if (hashRoom) void loadRoom(hashRoom);

// Card P2c (ADR-7c, 7d): a person approves or rejects the nodes of a version 3 graph by
// their hash. Card P3: or edits one, giving the corrected label; each decision is a review
// event in the ledger. Every label, citation and name is set with textContent.
const reviewForm = document.querySelector('#review-form');
const reviewGraphInput = document.querySelector('#review-graph');
const reviewName = document.querySelector('#review-name');
const reviewStatus = document.querySelector('#review-status');
const reviewNodes = document.querySelector('#review-nodes');
const reviewSubmit = reviewForm.querySelector('button[type="submit"]');
const decisionWords = { approve: 'Approved', edit: 'Edited', reject: 'Rejected' };
const stateOf = { approve: 'agreed', edit: 'edited', reject: 'rejected' };
// The node whose edit field is open, if any, and what was typed for each node, so a
// draft survives switching to another node and back.
let editingNode = null;
const editDrafts = new Map();
let reviewGraph = null;
let reviewing = false;

function citationText(graph, node) {
  const entry = (graph.citations ?? []).find(citation => citation.id === node.id);
  const lines = (entry?.lines ?? []).map(line => `L${line}`);
  const artifacts = (entry?.artifacts ?? []).map(artifact => `${artifact.kind} ${artifact.repo}@${artifact.ref}`);
  return [...lines, ...artifacts].join(', ') || 'nothing';
}

function reviewRow(graph, node) {
  const hash = (graph.nodeHashes ?? []).find(entry => entry.id === node.id)?.sha256;
  const review = (graph.reviews ?? []).find(entry => entry.nodeId === node.id && entry.nodeSha256 === hash);
  const item = document.createElement('li');
  item.dataset.node = node.id;
  item.dataset.state = stateOf[review?.decision] ?? 'proposed';
  const detail = [node.kind, node.status, node.to && `to ${node.to}`].filter(Boolean).join(' · ');
  item.append(textElement('p', detail, 'node-kind'), labelElement(node.label),
    textElement('p', `Cites ${citationText(graph, node)} · hash ${hash ? hash.slice(0, 12) + '…' : 'none'}`, 'room-note'),
    textElement('p', review ? `${decisionWords[review.decision]} by ${review.reviewer} (self-asserted)` : 'Not reviewed', 'proposal-state'));
  if (review?.decision === 'edit') {
    const edited = textElement('p', 'Corrected label: ', 'edited-label');
    edited.append(labelElement(review.label));
    item.append(edited);
  }
  const actions = document.createElement('div');
  actions.className = 'proposal-actions';
  for (const [decision, word] of [['approve', 'Approve'], ['edit', 'Edit'], ['reject', 'Reject']]) {
    const button = textElement('button', word, 'choice-button');
    button.type = 'button';
    button.dataset.decision = decision;
    button.setAttribute('aria-pressed', String(review?.decision === decision));
    button.disabled = reviewing || !hash;
    button.addEventListener('click', () => {
      if (decision !== 'edit') return reviewNode(node.id, hash, decision);
      // A second click on an open editor keeps what was typed.
      if (editingNode !== node.id) {
        editingNode = node.id;
        renderReview(graph);
      }
      reviewNodes.querySelector(`li[data-node="${CSS.escape(node.id)}"] .edit-label`)?.focus();
    });
    actions.append(button);
  }
  item.append(actions);
  if (editingNode === node.id && hash) item.append(editForm(node, hash, review));
  return item;
}

// Card P3: the field for a corrected label, filled in with the label as it is now.
function editForm(node, hash, review) {
  const form = document.createElement('form');
  form.className = 'edit-form';
  const id = `edit-${hash.slice(0, 12)}`;
  const label = textElement('label', 'Corrected label');
  label.htmlFor = id;
  const input = document.createElement('input');
  input.id = id;
  input.className = 'edit-label';
  // No maxLength: it counts UTF-16 units, while labels are limited to 500 code points.
  input.required = true;
  input.value = editDrafts.get(node.id) ?? (review?.decision === 'edit' ? review.label : node.label);
  // Locked while a decision is being saved, so what is shown is what was sent.
  input.disabled = reviewing;
  input.addEventListener('input', () => { editDrafts.set(node.id, input.value); });
  const save = textElement('button', 'Save edit', 'choice-button');
  save.type = 'submit';
  save.disabled = reviewing;
  const cancel = textElement('button', 'Cancel', 'choice-button');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    editingNode = null;
    editDrafts.delete(node.id);
    renderReview(reviewGraph);
    // Back to the node's Edit button, so a keyboard user keeps their place.
    reviewNodes.querySelector(`li[data-node="${CSS.escape(node.id)}"] button[data-decision="edit"]`)?.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!input.value.trim()) {
      reviewStatus.textContent = 'Type the corrected label first.';
      input.focus();
      return;
    }
    void reviewNode(node.id, hash, 'edit', input.value);
  });
  form.append(label, input, save, cancel);
  return form;
}

function renderReview(graph) {
  reviewGraph = graph;
  renderRows(reviewNodes, graph.packet.nodes, node => reviewRow(graph, node));
}

async function loadReview(id) {
  reviewStatus.textContent = 'Reading the graph…';
  reviewNodes.replaceChildren();
  reviewGraph = null;
  editingNode = null;
  editDrafts.clear();
  try {
    const { graph } = await request(`/api/graphs/${id}`);
    if (graph.packet.version !== 3) {
      reviewStatus.textContent = 'Only version 3 graphs are reviewed node by node.';
      return;
    }
    renderReview(graph);
    reviewStatus.textContent = Array.isArray(graph.nodeHashes)
      ? `${graph.packet.nodes.length} ${graph.packet.nodes.length === 1 ? 'node' : 'nodes'} of ${graph.packet.party}'s graph.`
      : 'This graph was stored before node hashes existed. Publish the same packet again to review it.';
  } catch (error) {
    reviewStatus.textContent = `Unable to read the graph. ${error.message}`;
  }
}

async function reviewNode(nodeId, nodeSha256, decision, label) {
  if (reviewing || !reviewGraph) return;
  const reviewer = reviewName.value.trim();
  if (!reviewer) {
    reviewStatus.textContent = 'Type your name first.';
    reviewName.focus();
    return;
  }
  reviewing = true;
  const graph = reviewGraph;
  for (const control of reviewNodes.querySelectorAll('button, input')) control.disabled = true;
  try {
    const { reviews } = await request(`/api/graphs/${graph.id}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(decision === 'edit' ? { nodeId, nodeSha256, decision, label, reviewer } : { nodeId, nodeSha256, decision, reviewer }),
    });
    reviewing = false;
    if (reviewGraph !== graph) return;
    if (editingNode === nodeId) editingNode = null;
    editDrafts.delete(nodeId);
    renderReview({ ...graph, reviews });
    reviewStatus.textContent = `${decisionWords[decision]} ${nodeId}.`;
  } catch (error) {
    reviewing = false;
    if (reviewGraph === graph) {
      renderReview(graph);
      reviewStatus.textContent = `Review failed. ${error.message}`;
    }
  } finally {
    reviewing = false;
    // P2c review: another graph opened while this decision was in flight was drawn with
    // its buttons disabled; draw it again, enabled.
    if (reviewGraph && reviewGraph !== graph) renderReview(reviewGraph);
  }
  // Focus goes back only to the graph this decision was for (P2c review round 2).
  if (reviewGraph?.id === graph.id) reviewNodes.querySelector(`li[data-node="${CSS.escape(nodeId)}"] button[data-decision="${decision}"]`)?.focus();
}

reviewForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  reviewSubmit.disabled = true;
  try {
    await loadReview(reviewGraphInput.value.trim());
  } finally {
    reviewSubmit.disabled = false;
  }
});
