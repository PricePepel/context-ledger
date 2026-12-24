// Card U14: the parts of the negotiation room that read its data and its address: the
// columns of the two parties, and which room the page shows. It loads after app.js and uses
// its functions, as first-run.js does. All text is set as text.

/** One party's nodes. Called by renderRoom in app.js. */
function partyColumn(party) {
  const column = document.createElement('section');
  column.className = 'party';
  column.setAttribute('aria-label', `Party ${party.party}`);
  column.append(textElement('h3', party.party), textElement('p', `Graph ${party.graphId.slice(0, 12)}…`, 'result-meta'));
  const list = document.createElement('ul');
  list.className = 'party-nodes';
  // Card U14: a decision this party has replaced is marked, so nobody reads it as current.
  // A room that names no current decisions marks nothing.
  const superseded = node => node.kind === 'decision' && party.currentDecisionIds?.includes(node.id) === false;
  renderRows(list, party.nodes, node => {
    const item = document.createElement('li');
    // Card G7: quoted or inferred, from the cited lines; nothing for a graph stored before G7.
    const detail = [node.kind, node.grounding, node.status, node.to && `to ${node.to}`, superseded(node) && 'superseded'].filter(Boolean).join(' · ');
    if (superseded(node)) item.dataset.superseded = 'true';
    if (node.grounding) item.dataset.grounding = node.grounding;
    item.append(textElement('span', detail, 'node-kind'), labelElement(node.label));
    return item;
  });
  column.append(list);
  return column;
}

const roomSection = document.querySelector('#room');
const roomHeading = document.querySelector('#room-heading');

/** Takes the person to the room, and again once `loads` settle, since they make the page longer. */
function goToRoom(loads) {
  const generation = roomGeneration;
  // A person who scrolls, clicks or types meanwhile is not pulled back.
  const moved = new AbortController();
  for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    window.addEventListener(type, () => moved.abort(), { passive: true, signal: moved.signal });
  }
  roomHeading.focus({ preventScroll: true });
  roomSection.scrollIntoView();
  void Promise.allSettled(loads).then(() => {
    if (!moved.signal.aborted && generation === roomGeneration && document.activeElement === roomHeading) roomSection.scrollIntoView();
    moved.abort();
  });
}

// Card U14: the page shows the room its address names, and no other: when it loads and
// whenever the address changes under it, by a room link followed in this tab, a jump within
// the page, or Back and Forward. The room is far down the page, so a room link goes there.
function followAddress() {
  const id = ledgerSession.roomInAddress();
  // Another room leaves the screen at once, so no choice is made in a room the address no longer names.
  if (id && id !== currentRoomId) closeRoom('', { keepAddress: true });
  if (id) return goToRoom([firstList, loadRoom(id)]);
  const cut = location.hash.startsWith('#room=');
  roomGeneration += 1;
  closeRoom(cut ? 'This room link is incomplete. Copy the whole link and open it again.' : '');
  if (cut) goToRoom([firstList]);
}
window.addEventListener('hashchange', followAddress);
followAddress();
