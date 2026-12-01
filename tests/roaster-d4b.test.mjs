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
  // Review round 1: words that end a range keep 3pm an opening time.
  for (const hours of ['Hours: 3pm – midnight', 'Hours: 3pm – late', 'Happy hour 3pm — close', 'Hours: Fri 3pm – Sat 2am',
    'Hours: 3pm — until late', 'Bar hours: 3pm – sunrise']) assert.equal(meets(closes, `<p>${hours}</p>`), false, hours);
});

test('D4b: Tuesday followed by its own hours is open, even after another day\'s closure', () => {
  const tuesday = 'Closed on Tuesdays';
  assert.equal(meets(tuesday, '<p>Closed Monday, Tuesday 7am–3pm.</p>'), false);
  assert.equal(meets(tuesday, '<p>Closed Monday; Tuesday: 7:00–15:00.</p>'), false);
  // A list of closed days still closes Tuesday.
  assert.equal(meets(tuesday, '<p>Closed Monday, Tuesday.</p>'), true);
  assert.equal(meets(tuesday, '<p>Closed on Tuesdays.</p>'), true);
  // Review round 1: times of day, not any digit; and only after another day's closure.
  for (const open of ['Closed Monday, Tuesday noon–3', 'Closed Monday, Tuesday – 7am-3pm', 'Closed Monday, Tuesday open 7-3']) {
    assert.equal(meets(tuesday, `<p>${open}.</p>`), false, open);
  }
  for (const closed of ['Closed Monday, Tuesday 15 March', 'Closed Tuesday 24 December', 'Closed Tuesday 7am–3pm for a private event']) {
    assert.equal(meets(tuesday, `<p>${closed}.</p>`), true, closed);
  }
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
  // Review round 1: Tuesday must open the clause, and "closed" must end it.
  for (const notClosed of ['Open Wednesday and Tuesday, Monday closed', 'Open Thursday, Tuesday, Monday closed',
    'We are open Wednesday to Saturday and Tuesday, Sunday closed', 'Wednesday, Tuesday, Monday closed',
    'Tuesday, Monday closed', 'Tuesday, closed on holidays only', 'Tuesday, closed for holidays']) {
    assert.equal(meets(tuesday, `<p>${notClosed}.</p>`), false, notClosed);
  }
  assert.equal(meets(tuesday, '<h2>Hours</h2><p>Tuesday, closed</p>'), true);
});

test('D4b review round 2: a range survives odd separators; a note after a dash is any other words', () => {
  const closes = 'Closes at 15:00';
  for (const range of ['Hours: Mon-Fri 3pm -- 6pm', 'Hours: Mon-Fri 3pm - ~6pm', 'Hours: Mon-Fri 3pm - (6pm)', 'Hours: Mon-Fri 3pm - six',
    'Hours 3pm - nine', 'Hours: 3pm – half past nine', 'Hours: 3pm – dusk']) assert.equal(meets(closes, `<p>${range}</p>`), false, range);
  for (const note of ['We close at 3pm — closed Tuesdays.', 'Hours: Mon–Fri 7am–3pm — closed Tuesday', 'Hours: Wed-Sun 7am-3pm — closing early on holidays',
    'Hours: Wed-Sun 7am-3pm — Saturdays until 4', 'Open 7am-3pm — Sat 8am-2pm', 'We close at 3pm — 15 minutes earlier on Fridays.',
    'Closes at 3pm - 2 for 1 pastries', 'Closes at 3pm - 10% off']) assert.equal(meets(closes, `<p>${note}</p>`), true, note);
});

test('D4b review round 2: more ways to give Tuesday its own hours, and day lists before "closed"', () => {
  const tuesday = 'Closed on Tuesdays';
  for (const open of ['Closed Monday, Tuesday 8-4', 'Closed Monday, Tuesday 9 to 5', 'Closed Monday, Tuesday 8.30am-3pm',
    'Closed Monday, Tuesday opens 8am', 'Closed Monday, Tuesday–Friday 7am–3pm', 'Closed Monday, Tuesday through Friday 7am-3pm',
    'Open Wednesday and Tuesday, closed']) assert.equal(meets(tuesday, `<p>${open}.</p>`), false, open);
  for (const closed of ['Monday and Tuesday, closed.', 'Monday, Tuesday, closed.', 'Mon, Tue, closed', 'Hours: Tuesday, closed',
    'Hours: Wednesday–Sunday 7am–3pm, Tuesday, closed', 'Monday 7am–3pm; Tuesday, closed.', 'Tuesday, closed (private event)',
    'Tuesday, closed - reopen Wednesday']) assert.equal(meets(tuesday, `<p>${closed}</p>`), true, closed);
});

test('D4b review round 3 (Codex): brackets, notes that start with a number, day endpoints and dates', () => {
  const club = 'Bean Club, $18 a month';
  assert.equal(meets(club, '<p>Bean Club: $5 (intro fee) one-time $18 per month.</p>'), false);
  assert.equal(meets(club, '<p>Bean Club: $5 (fee of $2 plus a one-time signup fee), then $18 per month.</p>'), true);
  const closes = 'Closes at 15:00';
  for (const note of ['We close at 3pm - 2 free samples', 'We close at 3pm - one last order per customer', 'We close at 3pm - 10.50% off',
    'Hours: 7am through 3pm - Sat 8am-2pm', 'Hours: 7am -- 3pm - Sat 8am-2pm', 'We close at 3pm - Saturdays until 4']) {
    assert.equal(meets(closes, `<p>${note}</p>`), true, note);
  }
  for (const range of ['Hours: 3pm - Fri. 9pm', 'Hours: 3pm - Saturday at 9pm', 'Hours: March 15 - 3pm - 9pm', 'Hours: 3pm - 9']) {
    assert.equal(meets(closes, `<p>${range}</p>`), false, range);
  }
  const tuesday = 'Closed on Tuesdays';
  for (const closed of ['Closed Monday, Tuesday 15.03', 'Tuesday, closed [staff training]']) assert.equal(meets(tuesday, `<p>${closed}</p>`), true, closed);
  for (const open of ['Open Wednesday at 8.30am and Tuesday, closed', 'Open Wed., Tuesday, closed', 'Tuesday, closed-minded discussions welcome',
    'Closed Monday, Tuesday from 8am']) assert.equal(meets(tuesday, `<p>${open}</p>`), false, open);
});

test('D4b review round 4 (Codex): dates, square brackets, "until" notes, "and" lists and "Wed."', () => {
  assert.equal(meets('Bean Club, $18 a month', '<p>Bean Club: $5 (introductory fee. One-time signup only), then $18 per month.</p>'), true);
  const closes = 'Closes at 15:00';
  for (const range of ['Hours: 2025-10-13 - 3pm - 9pm.', 'Hours: 3pm - [9pm].', 'Hours: 3pm - until 9pm']) assert.equal(meets(closes, `<p>${range}</p>`), false, range);
  for (const note of ['We close at 3pm - until further notice.', 'We close at 3pm - half past the posted event start time.']) {
    assert.equal(meets(closes, `<p>${note}</p>`), true, note);
  }
  const tuesday = 'Closed on Tuesdays';
  assert.equal(meets(tuesday, '<p>Closed Monday, Tuesday 15-16 March.</p>'), true);
  for (const open of ['Closed Monday and Tuesday 7am-3pm.', 'Open Wed. and Tuesday, closed.', 'Tuesday; closed.']) {
    assert.equal(meets(tuesday, `<p>${open}</p>`), false, open);
  }
  assert.equal(meets(tuesday, '<p>Closed Monday and Tuesday.</p>'), true);
});

test('D4b review round 5 (Codex): the two regressions against main', () => {
  assert.equal(meets('Closes at 15:00', '<p>Hours: 7am–11am — 3pm–9pm.</p>'), false);
  assert.equal(meets('Closes at 15:00', '<p>Hours: 7am -- 3pm - Sat 8am-2pm</p>'), true);
  assert.equal(meets('Closed on Tuesdays', '<p>Closed on Monday, Tuesday 15–16 of March.</p>'), true);
});
