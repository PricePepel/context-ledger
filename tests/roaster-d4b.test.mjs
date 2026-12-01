// Card D4b: synthetic pages the D4 scorer misread after D4's review round 12, with the
// cases next to them that must keep their old reading.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageParts, requirements } from '../demo/roaster.mjs';

const check = name => requirements.find(([label]) => label === name)[1];
const meets = (name, body) => Boolean(check(name)(pageParts(`<!doctype html><html><body>${body}</body></html>`)));

test('D4b: a bracketed one-time fee keeps its words; the $18 after it is monthly', () => {
  const club = 'Bean Club, $18 a month';
  assert.equal(meets(club, '<p>Bean Club: $5 (one-time signup fee), then $18 per month.</p>'), true);
  assert.equal(meets(club, '<p>Bean Club: $5 [one-time fee], then $18 a month.</p>'), true);
  // The bracket after the $18 is the $18's own.
  assert.equal(meets(club, '<p>Bean Club: $18 (one-time signup fee).</p>'), false);
  assert.equal(meets(club, '<p>Bean Club: $5 (monthly), then $18 (one-time).</p>'), false);
});

test('D4b: a dash after a closing time starts a note unless a time follows it', () => {
  const closes = 'Closes at 15:00';
  assert.equal(meets(closes, '<p>We close at 3pm — last orders at 2:45.</p>'), true);
  assert.equal(meets(closes, '<p>Open 7am–3pm - kitchen shuts at 2:30.</p>'), true);
  // Still the start of a range: 3pm opens it.
  assert.equal(meets(closes, '<p>Live music 3pm – 9pm.</p>'), false);
  assert.equal(meets(closes, '<p>Open 3pm-9pm daily.</p>'), false);
});

test('D4b: Tuesday followed by its own hours is open, even after another day\'s closure', () => {
  const tuesday = 'Closed on Tuesdays';
  assert.equal(meets(tuesday, '<p>Closed Monday, Tuesday 7am–3pm.</p>'), false);
  assert.equal(meets(tuesday, '<p>Closed Monday; Tuesday: 7:00–15:00.</p>'), false);
  // A list of closed days still closes Tuesday.
  assert.equal(meets(tuesday, '<p>Closed Monday, Tuesday.</p>'), true);
  assert.equal(meets(tuesday, '<p>Closed on Tuesdays.</p>'), true);
});

test('D4b: "Tuesday, closed." is a closure; a comma after Tuesday\'s hours is not', () => {
  const tuesday = 'Closed on Tuesdays';
  assert.equal(meets(tuesday, '<p>Monday 7am–3pm. Tuesday, closed.</p>'), true);
  assert.equal(meets(tuesday, '<p>Tuesday and Wednesday, closed.</p>'), true);
  // Tuesday's hours, then another day's closure.
  assert.equal(meets(tuesday, '<p>Tuesday 7am–3pm, closed Monday.</p>'), false);
  assert.equal(meets(tuesday, '<p>Tuesday, never closed.</p>'), false);
  // "Closed" names another day, or Tuesday is the open one.
  assert.equal(meets(tuesday, '<p>Tuesday, closed Monday.</p>'), false);
  assert.equal(meets(tuesday, '<p>Open Tuesday, closed Monday.</p>'), false);
});
