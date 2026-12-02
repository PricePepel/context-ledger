// Card D4b: synthetic pages the D4 scorer misread after D4's review round 12, the cases next to
// them that must keep their old reading, and the review rounds' regression cases (docs/evals/D4b.md,
// D4b). Inputs that read as they did before D4b and are still wrong are on Backlog card D4c.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageParts, requirements, stale } from '../demo/roaster.mjs';

const check = name => [...requirements, ...stale].find(([label]) => label === name)[1];
const meets = (name, body) => Boolean(check(name)(pageParts(`<!doctype html><html><body>${body}</body></html>`)));
const expect = (name, value, inputs) => {
  for (const input of inputs) assert.equal(meets(name, `<p>${input}</p>`), value, input);
};
const club = 'Bean Club, $18 a month';
const closes = 'Closes at 15:00';
const tuesday = 'Closed on Tuesdays';

test('D4b item 1: a bracket after an earlier amount is that amount\'s', () => {
  expect(club, true, ['Bean Club: $5 (one-time signup fee), then $18 per month.', 'Bean Club: $5 [one-time fee], then $18 a month.',
    // Review rounds 3 and 4: an amount or a full stop inside the bracket.
    'Bean Club: $5 (fee of $2 plus a one-time signup fee), then $18 per month.',
    'Bean Club: $5 (introductory fee. One-time signup only), then $18 per month.',
    // Review round 10: a bracket with monthly wording is not the earlier amount's.
    'Bean Club: $5 (deposit. Monthly membership price: ) $18.']);
  expect(club, false, ['Bean Club: $18 (one-time signup fee).', 'Bean Club: $5 (monthly), then $18 (one-time).',
    // Review round 3: words after the bracket are not the earlier amount's.
    'Bean Club: $5 (intro fee) one-time $18 per month.']);
});

test('D4b item 2: a dash after a closing time starts a note only when a note plainly follows', () => {
  expect(closes, true, ['We close at 3pm — last orders at 2:45.', 'Closing at 3pm — kitchen shuts at 2:30.',
    // Review rounds 2 and 3: other words, and numbers that are counts.
    'We close at 3pm — closed Tuesdays.', 'We close at 3pm — 15 minutes earlier on Fridays.', 'Closes at 3pm - 2 for 1 pastries', 'Closes at 3pm - 10% off',
    'We close at 3pm - 2 free samples', 'We close at 3pm - 10.50% off']);
  // Still ranges, as before D4b: 3pm opens them.
  expect(closes, false, ['Live music 3pm – 9pm.', 'Open 3pm-9pm daily.', 'Hours: 3pm – midnight', 'Hours: 3pm – late',
    'Happy hour 3pm — close', 'Hours: Fri 3pm – Sat 2am', 'Hours: 3pm — until late', 'Bar hours: 3pm – sunrise',
    'Hours: Mon-Fri 3pm -- 6pm', 'Hours: Mon-Fri 3pm - ~6pm', 'Hours: Mon-Fri 3pm - (6pm)', 'Hours: Mon-Fri 3pm - six',
    'Hours 3pm - nine', 'Hours: 3pm – half past nine', 'Hours: 3pm – dusk', 'Hours: 3pm - Fri. 9pm', 'Hours: 3pm - Saturday at 9pm',
    'Hours: March 15 - 3pm - 9pm', 'Hours: 3pm - 9', 'Hours: 2025-10-13 - 3pm - 9pm.', 'Hours: 3pm - [9pm].', 'Hours: 3pm - until 9pm',
    // Review rounds 5 and 6: regressions against main, now read as main reads them.
    'Hours: 7am–11am — 3pm–9pm.', 'Hours: 7am-11am - 3pm -- 9pm', 'Hours: 7am-11am - 3pm to 9pm', 'Hours: 7am-11am - 3pm - [9pm]',
    'Hours: 7am-11am - 3pm - Sat 2am', 'Hours: 3pm - 21.00', 'Hours: 3pm - 9 p.m', 'Hours: 3pm - Fri 9', 'Hours: 3pm - 9 at night',
    // Review round 7: a time after another range's end starts the next range.
    'Hours: 7am-11am - 3pm - sundown', 'Hours: 7am-11am - 3pm - after dark', 'Hours: 7am-11am - 3pm - kitchen shuts at 2:30',
    // Review round 8: the first range may end with "to" or "until".
    'Hours: 7am to 11am - 3pm - closing at 9pm', 'Hours: 7am until 11am - 3pm - closing at 9pm',
    // Review round 9: minutes in the first range's end.
    'Hours: 7am-11:30am - 3pm - closing at 9pm', 'Hours: 7am to 11:30am - 3pm - closing at 9pm',
    // Review round 10: a word between "to" and the first range's end.
    'Hours: 7am to about 11am - 3pm - closing at 9pm.']);
  for (const hours of ['Hours: 5pm - 21.00', 'Hours: 7am-11am - 5pm - sundown', 'Hours: 7am to 11am - 5pm - closing at 9pm',
    'Hours: 7am-11:30am - 5pm - closing at 9pm', 'Hours: 7am to about 11am - 5pm - closing at 9pm.',
    // Review round 11: a side event's range is not the café's closing time.
    'Open 7am–3pm daily. Happy hour 3pm–5pm — espresso half price.', 'Open 7am–3pm. Yoga 3pm–5pm — mats provided.',
    'Open 11am to 3pm. Happy hour 3pm to 5pm — espresso half price.', 'Closes at 3pm. Live music 2pm–5pm — no cover.']) {
    assert.equal(meets('Old closing time 17:00', `<p>${hours}</p>`), false, hours);
  }
});

test('D4b item 3: after another day\'s closure, Tuesday with its own opening hours is open', () => {
  expect(tuesday, false, ['Closed Monday, Tuesday 7am–3pm.', 'Closed Monday; Tuesday: 7:00–15:00.', 'Closed Monday, Tuesday noon–3.',
    'Closed Monday, Tuesday – 7am-3pm.', 'Closed Monday, Tuesday open 7-3.', 'Closed Monday, Tuesday 8.30am-3pm.',
    'Closed Monday, Tuesday opens 8am.', 'Closed Monday, Tuesday–Friday 7am–3pm.', 'Closed Monday, Tuesday through Friday 7am-3pm.']);
  // Still closed: a list of closed days, dates, a single time, and no other day before Tuesday.
  expect(tuesday, true, ['Closed Monday, Tuesday.', 'Closed on Tuesdays.', 'Closed Monday and Tuesday.', 'Closed Monday, Tuesday 15 March.',
    'Closed Tuesday 24 December.', 'Closed Tuesday 7am–3pm for a private event.', 'Closed Monday, Tuesday 15.03',
    'Closed Monday, Tuesday 15-16 March.', 'Closed on Monday, Tuesday 15–16 of March.',
    // Review round 6: regressions against main, now read as main reads them.
    'Closed Monday, Tuesday 15-16th of March', 'Closed Monday, Tuesday 15-16 (March)', 'Closed Monday, Tuesday 15-16/03',
    'Closed Monday and Tuesday from 8am for a private event',
    // Sweep: "and" may share "Closed" with the hours (a closure during them), so it reads as before.
    'Closed Monday and Tuesday 7am-3pm.', 'Closed Monday and Tuesday from 8am to 3pm.',
    // Review round 7: ", and" shares "Closed"; the clause calls the hours a closure.
    'Closed Monday, and Tuesday 7am-3pm for staff training.', 'Closed Monday, Tuesday 7am-3pm (closed for staff training).',
    // Review round 8: the closure names Tuesday itself, or the clause says there is no service.
    'Closed Tuesday, Tuesday 7am-3pm for staff training.', 'Closed Tuesday, Tuesday 7am–3pm.', 'Closed Tuesdays, Tuesday 7am–3pm', 'Closed Monday, Tuesday 7am-3pm (no service).',
    'Closed Monday, Tuesday 7am-3pm (not open to the public).',
    // Review round 9: any words after the hours keep the old reading.
    'Closed Monday, Tuesday 7 a.m. to 3 p.m. (closed for staff training).',
    'Closed Monday, Tuesday 7am-3pm (staff training only; customers turned away).',
    // Review round 10: the next day must have hours too; a semicolon does not end the hours' clause.
    'Closed Monday, Tuesday 7am-3pm, Wednesday all day for staff training.', 'Closed Monday, Tuesday 7am-3pm; both days for maintenance.']);
  expect(tuesday, false, ['Closed Monday, Tuesday 7 a.m. to 3 p.m.', 'Closed Monday, Tuesday 7am-3pm, Wednesday 8am-2pm.']);
});

test('D4b item 4: "Tuesday, closed." is a closure when only day names come before the comma', () => {
  expect(tuesday, true, ['Monday 7am–3pm. Tuesday, closed.', 'Tuesday and Wednesday, closed.', 'Monday and Tuesday, closed.',
    'Monday, Tuesday, closed.', 'Mon, Tue, closed', 'Hours: Tuesday, closed', 'Hours: Wednesday–Sunday 7am–3pm, Tuesday, closed',
    'Monday 7am–3pm; Tuesday, closed.', 'Tuesday, closed (private event)', 'Tuesday, closed [staff training]',
    'Tuesday, closed - reopen Wednesday']);
  assert.equal(meets(tuesday, '<h2>Hours</h2><p>Tuesday, closed</p>'), true);
  expect(tuesday, false, ['Tuesday 7am–3pm, closed Monday.', 'Tuesday, never closed.', 'Tuesday, closed Monday.', 'Open Tuesday, closed Monday.',
    'Open Wednesday and Tuesday, Monday closed.', 'Open Thursday, Tuesday, Monday closed.',
    'We are open Wednesday to Saturday and Tuesday, Sunday closed.', 'Wednesday, Tuesday, Monday closed.', 'Tuesday, Monday closed.',
    'Tuesday, closed on holidays only.', 'Tuesday, closed for holidays.', 'Open Wednesday and Tuesday, closed.',
    'Open Wednesday at 8.30am and Tuesday, closed', 'Open Wed., Tuesday, closed', 'Open Wed. and Tuesday, closed.',
    'Tuesday, closed-minded discussions welcome', 'Tuesday; closed.', 'Open Weds. and Tuesday, closed.',
    // Review round 6: a regression against main, now read as main reads it.
    'Tuesday, closed, except 8am to noon.', 'Tuesday, closed (except 8am to noon)', 'Tuesday, closed - open from noon',
    // Review round 7: an exception anywhere later in the clause.
    'Tuesday, closed ( except 8am to noon)', 'Tuesday, closed (reopens at noon)', 'Tuesday, closed (staff training) but open from noon',
    // Review round 9: "a.m." does not end the clause; an ellipsis or a time-only bracket qualifies "closed".
    'Open from 8 a.m. Tuesday, closed.', 'Tuesday, closed... except from 8am to noon.', 'Tuesday, closed (8am-12pm only).',
    // Review round 10: "am." does not end the clause; a reopening note limits the closure.
    'Open Wednesday at 8 am. and Tuesday, closed.', 'Tuesday, closed (service resumes at noon).']);
});

test('D4b review rounds 11 and 12: a range before the dash never makes a closing time; only "close at" does', () => {
  expect(closes, false, ['Brunch Sat 1pm–3pm — mimosas.', 'Happy hour 1pm–3pm — cold brew specials.',
    'Open mic night 1pm–3pm — sign-up at the counter', 'Happy hours 1pm–3pm — espresso half price', 'Open house 1pm to 3pm — free samples',
    'Opening night party 1pm – 3pm — free samples', 'Hours of the tasting: 1pm–3pm — bring a friend']);
  for (const side of ['Happy hours 3pm–5pm — espresso half price', 'Open mic Tuesdays 3pm–5pm — sign up at the counter',
    'Hours: 7am–3pm (happy hour 3pm–5pm — espresso half price)', 'Open daily 7am–3pm, with happy hour 3pm–5pm — espresso half price',
    'Open 7am–3pm; happy hour 3pm–5pm — all espresso half price', 'Hours: Mon–Fri 7am–3pm, cupping Fridays 4pm–5pm — book ahead',
    'We open at 7am and close at 3pm, workshops run 3pm–5pm — see events']) assert.equal(meets('Old closing time 17:00', `<p>${side}</p>`), false, side);
});
