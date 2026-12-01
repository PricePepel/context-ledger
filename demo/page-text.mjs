// Card D4 (split out by D4b): how the D4 scorer reads a generated page. It takes out hidden
// elements and comments and folds the visible text, CSS and colour attributes to lower case,
// with block breaks marked "|" and heading starts "§". demo/roaster.mjs scores what it returns.
// Moved unchanged from roaster.mjs; fold, anyTag and attributesOf are now exported for it.

export const fold = text => text.toLowerCase().replace(/\s+/gu, ' ');

// Block-level ends become " | " so a check never reads across two rows, items or paragraphs.
// Table cells and inline elements do not, so "Tue | Closed" stays one row: "tue closed".
const blockEnd = /<\/(li|tr|p|div|h[1-6]|section|article|header|footer|ul|ol|table|nav|figure|blockquote)>|<br\s*\/?>/giu;

const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

// A tag, open or close, whose attribute values may be quoted: a ">" or "</div>" inside quotes
// stays part of the tag.
export const anyTag = /<(\/?)([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/giu;
const attribute = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gu;

/** A tag's attributes as a map of lower-case names to values ('' when it has none). */
export function attributesOf(source) {
  const found = new Map();
  for (const [, name, double, single, bare] of source.matchAll(attribute)) {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, double ?? single ?? bare ?? '');
  }
  return found;
}

const hidingRule = /display\s*:\s*none|visibility\s*:\s*hidden/iu;

/** CSS with every at-rule block (@media, @supports, ...) taken out, nested braces counted:
 * a rule that hides something only on some screens does not hide it from the scorer. */
function withoutAtRules(css) {
  let out = '';
  let index = 0;
  for (let at = css.indexOf('@', index); at >= 0; at = css.indexOf('@', index)) {
    const open = css.indexOf('{', at);
    const semicolon = css.indexOf(';', at);
    out += css.slice(index, at);
    if (open < 0 || (semicolon >= 0 && semicolon < open)) { index = semicolon < 0 ? css.length : semicolon + 1; continue; }
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}' && --depth === 0) break;
    }
    index = end + 1;
  }
  return out + css.slice(index);
}

/** The classes and IDs a page's stylesheets hide outright: a simple `.name`, `#name` or
 * `tag.name` selector in a rule, outside any at-rule, that sets `display: none` or
 * `visibility: hidden`. Compound selectors (".menu .item", ":hover") are left alone. */
export function hiddenSelectors(html) {
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/giu)].map(match => match[1]).join('\n')
    .replace(/\/\*[\s\S]*?\*\//gu, ' ');
  const classes = new Set();
  const ids = new Set();
  for (const [, selectors, body] of withoutAtRules(css).matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!hidingRule.test(body)) continue;
    for (const selector of selectors.split(',')) {
      // Kept as "tag|name", with "*" for no tag: "button.mobile-only" hides buttons only.
      const simple = /^\s*([a-z][\w-]*)?([.#])([\w-]+)\s*$/iu.exec(selector);
      if (simple) (simple[2] === '.' ? classes : ids).add(`${(simple[1] ?? '*').toLowerCase()}|${simple[3].toLowerCase()}`);
    }
  }
  return { classes, ids };
}

/** Whether a tag's attributes hide it: `hidden`, `aria-hidden="true"`, an inline style with
 * `display: none` or `visibility: hidden`, or a class or ID the page's stylesheet hides.
 * Words inside other attributes' values do not count. */
function hides(source, hidden = { classes: new Set(), ids: new Set() }, tag = '*') {
  const found = attributesOf(source);
  const classes = (found.get('class') ?? '').toLowerCase().split(/\s+/u).filter(Boolean);
  const id = (found.get('id') ?? '').toLowerCase();
  const listed = (set, name) => Boolean(name) && (set.has(`*|${name}`) || set.has(`${tag}|${name}`));
  return found.has('hidden') || /^\s*true\s*$/iu.test(found.get('aria-hidden') ?? '')
    || hidingRule.test(found.get('style') ?? '')
    || classes.some(name => listed(hidden.classes, name)) || listed(hidden.ids, id);
}

/** The page with every hidden element removed, up to its matching close tag (nesting counted). */
export function withoutHidden(html) {
  const hidden = hiddenSelectors(html);
  const tags = new RegExp(anyTag.source, anyTag.flags);
  let out = '';
  let kept = 0;
  for (let open = tags.exec(html); open; open = tags.exec(html)) {
    const [whole, closing, name, source] = open;
    // The page's own <html>, <head> and <body> are never treated as hidden.
    if (closing || ['html', 'head', 'body'].includes(name.toLowerCase()) || !hides(source, hidden, name.toLowerCase())) continue;
    out += `${html.slice(kept, open.index)} `;
    kept = tags.lastIndex;
    const tagName = name.toLowerCase();
    if (!voidTags.has(tagName) && !/\/>$/u.test(whole)) {
      let depth = 1;
      let tag = null;
      while (depth > 0 && (tag = tags.exec(html))) {
        if (tag[2].toLowerCase() !== tagName) continue;
        if (tag[1]) depth -= 1;
        else if (!/\/>$/u.test(tag[0])) depth += 1;
      }
      // An element that is never closed hides the rest of the page.
      kept = tag ? tags.lastIndex : html.length;
    }
    tags.lastIndex = kept;
  }
  return out + html.slice(kept);
}

/** Visible body text, CSS and attribute values of a page, each folded to lower case. */
export function pageParts(html) {
  // Hidden elements are not shown to a visitor, so they earn nothing and their text is not read.
  const bare = withoutHidden(html.replace(/<!--[\s\S]*?-->/gu, ' '));
  const css = [...bare.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/giu)].map(match => match[1])
    .concat([...bare.matchAll(/style\s*=\s*"([^"]*)"/giu)].map(match => match[1]))
    .join(' ').replace(/\/\*[\s\S]*?\*\//gu, ' ');
  const attributes = [...bare.matchAll(/\b(fill|stroke|color|stop-color|href)\s*=\s*"([^"]*)"/giu)].map(match => match[2]).join(' ');
  const text = bare
    .replace(/<head[\s\S]*?<\/head>/giu, ' ').replace(/<title[\s\S]*?<\/title>/giu, ' ')
    .replace(/<script[\s\S]*?<\/script>/giu, ' ').replace(/<style[\s\S]*?<\/style>/giu, ' ')
    // Tags go with their quoted attribute values whole (a ">" inside a title is not the tag's end);
    // what is left, such as <!doctype html>, goes after. A heading's start is marked "§", so a
    // price after a second heading is not taken for the first one's.
    .replace(/<h[1-6]\b(?:[^>"']|"[^"]*"|'[^']*')*>/giu, ' § ')
    .replace(blockEnd, ' | ').replace(anyTag, ' ').replace(/<[^>]+>/gu, ' ')
    .replace(/&nbsp;/gu, ' ').replace(/&amp;/gu, '&').replace(/&#36;|&dollar;/gu, '$')
    .replace(/&ndash;|&mdash;|&#8211;|&#8212;/gu, '-').replace(/&quot;|&#34;/gu, '"').replace(/&#39;|&rsquo;|&apos;/gu, "'")
    // Nested closings ("</h3></header>") make one break, so "next block" means the next one with text.
    .replace(/\|(\s*\|)+/gu, '|');
  return { text: fold(text), css: fold(css), attributes: fold(attributes), html: fold(bare) };
}
