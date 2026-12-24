import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Card U13: the orchestration panel's dark set passes WCAG 2.2 AA. Text pairs need 4.5:1
// (1.4.3); control edges and focus rings need 3:1 against what they sit on (1.4.11).
const css = readFileSync(new URL('../../public/console/orchestra.css', import.meta.url), 'utf8');

function darkSet() {
  const block = css.match(/\.orchestra\[data-theme="dark"\] \{([^}]*)\}/u)?.[1];
  assert.ok(block, 'orchestra.css has a dark block');
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/giu)].map(([, name, value]) => [name, value]));
}

function luminance(hex) {
  const channel = value => {
    const c = parseInt(value, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [1, 3, 5].map(at => channel(hex.slice(at, at + 2)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

test('U13: text in the dark panel passes 4.5:1 on every surface it sits on', () => {
  const set = darkSet();
  const surfaces = ['o-bg', 'page', 'paper'];
  for (const fore of ['ink', 'soft', 'ctm-link', 'ctm-quoted', 'ctm-inferred', 'o-bad', 'violet']) {
    for (const back of surfaces) {
      const ratio = contrast(set[fore], set[back]);
      assert.ok(ratio >= 4.5, `${fore} on ${back} is ${ratio.toFixed(2)}:1`);
    }
  }
  const pairs = [
    ['ctm-button-text', 'ctm-button-fill'], ['ctm-button-text', 'ctm-button-fill-hover'],
    ['ctm-quoted', 'ctm-quoted-fill'], ['ctm-inferred', 'ctm-inferred-fill'], ['ink', 'ctm-quoted-fill'],
    ['soft', 'ctm-quoted-fill'], ['ink', 'peach'], ['ink', 'ctm-pixel-lilac'], ['ink', 'violet-deep'],
  ];
  for (const [fore, back] of pairs) {
    const ratio = contrast(set[fore], set[back]);
    assert.ok(ratio >= 4.5, `${fore} on ${back} is ${ratio.toFixed(2)}:1`);
  }
});

test('U13: control edges, frames and the focus ring pass 3:1 in the dark panel', () => {
  const set = darkSet();
  for (const back of ['o-bg', 'page']) {
    for (const fore of ['o-control', 'violet']) {
      const ratio = contrast(set[fore], set[back]);
      assert.ok(ratio >= 3, `${fore} on ${back} is ${ratio.toFixed(2)}:1`);
    }
  }
});
