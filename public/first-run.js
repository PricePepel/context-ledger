// Card E1: first-run help on the library page. It loads after app.js and uses its
// `request`, so every call carries the sign-in session. All text is set as text.

// At localhost the ledger issues no browser session (P1f), so say which address works.
// The link is built from this page's own port, never from data.
const addressNote = document.querySelector('#address-note');
if (location.hostname !== '127.0.0.1') {
  const address = `http://127.0.0.1${location.port ? `:${location.port}` : ''}/`;
  const link = document.createElement('a');
  link.textContent = address;
  link.href = address;
  addressNote.replaceChildren(`This page is open at ${location.hostname}. Sign-in works only at 127.0.0.1: open `, link, ' instead.');
  addressNote.hidden = false;
}

// The graph ID inputs suggest the ledger's newest graphs, so nobody has to copy a
// 64-character ID. A suggestion's value is the ID and its label is set as text. Typing an
// ID works as before, and a failed list (signed out, say) leaves the inputs as they were.
const graphOptions = document.querySelector('#graph-options');
const graphOptionLabel = graph => [
  graph.party || 'no party',
  graph.sessionTitle || 'untitled session',
  typeof graph.createdAt === 'string' ? graph.createdAt.slice(0, 10) : '',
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
    .catch(() => {})
    .finally(() => { graphOptionsRequest = null; });
  return graphOptionsRequest;
}
for (const input of document.querySelectorAll('input[list="graph-options"]')) input.addEventListener('focus', loadGraphOptions);
