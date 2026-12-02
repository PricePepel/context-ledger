// Card H17: where code fences and HTML comment blocks begin and end in Markdown, read the
// way CommonMark reads them, in one place. scripts/check-structure.mjs (the heading rule),
// scripts/docs-index.mjs and K1's scripts/project-context.mjs all use it, so they agree.
// Node built-ins only.

// A fence closes only on a run of the same character at least as long as the one that
// opened it, alone on its line (CommonMark), so a shorter run inside it is text (H16 round 1).
// A fence may also open on a list item's line ("- ```md", "10. ~~~"); its closing run may
// be indented by up to three spaces more than the item's content (H16 rounds 5 and 6).
const fenceRun = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/u;
const fenceClose = /^( *)(`{3,}|~{3,})[ \t]*$/u;
const byteOrderMark = String.fromCodePoint(0xfeff);

// The lines outside code fences and HTML comment blocks, each as { index, bare, number }:
// its offset in the text, the line without its line ending or a leading byte order mark,
// and its 0-based line number.
export function proseLines(text) {
  const prose = [];
  let fence = null;
  let comment = false;
  // The content column of the list item the scan is in, or null outside a list. A fence
  // opened inside an item, on its marker line or on a continuation line, ends with the
  // item (H16 round 7, fixed by H17; continuation lines from H17 round 2).
  let item = null;
  let index = 0;
  let number = 0;
  for (const line of text.split('\n')) {
    // A byte order mark before the first heading does not hide it (the raw-character
    // rule still reports the mark itself).
    const bare = (index === 0 && line.startsWith(byteOrderMark) ? line.slice(1) : line).replace(/\r$/u, '');
    const indent = bare.length - bare.trimStart().length;
    const listMarker = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u.exec(bare)?.[0];
    // A non-blank line indented less than the item's content leaves the item and its fence,
    // and is read as ordinary text. This comes first, so a sibling item that ends the fence
    // starts an item of its own (H17 round 3).
    if (fence?.list && bare.trim() && indent < fence.indent) fence = null;
    if (!fence && !comment && listMarker) item = listMarker.length;
    else if (bare.trim() && item !== null && indent < item) item = null;
    // Inside an item, an opener may sit up to three spaces past the item's content.
    const inner = item !== null && !listMarker && indent >= item ? bare.slice(item) : null;
    const marker = (inner !== null ? fenceRun.exec(inner) : fenceRun.exec(bare))?.[1];
    // A backtick run with a backtick after it is not a fence opener (CommonMark).
    const opens = marker && !(marker[0] === '`' && bare.slice(bare.indexOf(marker) + marker.length).includes('`'));
    if (comment) {
      // An HTML comment block runs to the line holding "-->": nothing in it is a heading
      // or a fence (CommonMark HTML block 2; H16 round 4).
      if (bare.includes('-->')) comment = false;
    } else if (fence) {
      // The closing run may be indented up to three spaces past the item's content in a
      // list, and up to three spaces at the top level, whatever the opener's own indent
      // (H16 round 7, fixed by H17).
      const [, indent = '', close] = fenceClose.exec(bare) ?? [];
      const room = fence.list ? fence.indent + 3 : 3;
      if (close && close[0] === fence.run[0] && close.length >= fence.run.length && indent.length <= room) fence = null;
    } else if (/^ {0,3}<!--/u.test(bare)) {
      comment = !bare.slice(bare.indexOf('<!--') + 4).includes('-->');
    } else if (opens) {
      const at = bare.indexOf(marker);
      fence = listMarker ? { run: marker, indent: at, list: true }
        : inner !== null ? { run: marker, indent: item, list: true }
          : { run: marker, indent: at, list: false };
    } else {
      prose.push({ index, bare, number });
    }
    index += line.length + 1;
    number += 1;
  }
  return prose;
}
