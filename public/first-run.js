// Card E1: first-run help on the library page. It loads after app.js and uses its
// `request`, so every call carries the sign-in session. All text is set as text.

// At localhost the ledger issues no browser session (P1f), so say which address works.
// The link is built from this page's own port, never from data. The ledger answers only
// at 127.0.0.1 or localhost with its own port, so the port is right whenever it served
// this page itself; behind a proxy that rewrites Host the link would name the proxy's.
const addressNote = document.querySelector('#address-note');
if (location.hostname !== '127.0.0.1') {
  const address = `http://127.0.0.1${location.port ? `:${location.port}` : ''}/`;
  const link = document.createElement('a');
  link.textContent = address;
  // Card U14: a room link opened here keeps its room.
  const follow = () => {
    const room = ledgerSession.roomInAddress();
    link.href = room ? `${address}#room=${room}` : address;
  };
  follow();
  window.addEventListener('hashchange', follow);
  addressNote.replaceChildren(`This page is open at ${location.hostname}. Sign-in works only at 127.0.0.1: open `, link, ' instead.');
  addressNote.hidden = false;
}

// The graph ID inputs suggest the ledger's newest graphs, so nobody has to copy a
// 64-character ID. A suggestion's value is the ID and its label is set as text, with
// control, format and bidi characters of a session title escaped by app.js's pathLabel,
// since an option cannot isolate them. The label ends with the graph's version: a room
// takes version 2 and 3 graphs and a review version 3. Typing an ID works as before. A
// list that fails leaves the inputs as they were, and a signed-out one clears them.
const graphOptions = document.querySelector('#graph-options');
const graphOptionLabel = graph => [
  graph.party || 'no party',
  graph.sessionTitle ? pathLabel(graph.sessionTitle) : 'untitled session',
  typeof graph.createdAt === 'string' ? graph.createdAt.slice(0, 10) : '',
  Number.isInteger(graph.version) ? `v${graph.version}` : '',
].filter(Boolean).join(' · ');
let graphOptionsRequest = null;
function loadGraphOptions() {
  graphOptionsRequest ??= request('/api/graphs?limit=50')
    .then(({ graphs }) => {
      graphOptions.replaceChildren(...graphs.map(graph => {
        const option = document.createElement('option');
        option.value = graph.id;
        option.label = graphOptionLabel(graph);
        return option;
      }));
    })
    .catch(error => { if (error.status === 401) graphOptions.replaceChildren(); })
    .finally(() => { graphOptionsRequest = null; });
  return graphOptionsRequest;
}
for (const input of document.querySelectorAll('input[list="graph-options"]')) input.addEventListener('focus', loadGraphOptions);
