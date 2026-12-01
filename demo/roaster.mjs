// Card D4: the synthetic client chat for the website build demo, the client's final
// requirements, and the scorer. Mara, Tidewater Roast Co., every address, phone number
// and price here are made up. Run `node demo/roaster.mjs` to write the JSONL next to it.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { anyTag, attributesOf, fold, pageParts } from './page-text.mjs';

const turn = (role, content) => JSON.stringify({ type: role, message: { role, content } });

// Website work chatter a receiving agent has to read past. None of it states a requirement.
const chatter = [
  ['Can you explain what a favicon is? My nephew keeps mentioning it.',
    'A favicon is the small icon in the browser tab. We can make one from your logo mark later; it does not change the page itself.'],
  ['I took some photos of the roaster this morning but the light was bad.',
    'No problem. The first version will use colour blocks and simple illustrations, so photos can come in later without changing the layout.'],
  ['What does responsive mean exactly?',
    'It means the same page rearranges itself for a phone, a tablet and a laptop, so nobody has to zoom in to read the menu.'],
  ['My accountant asked whether the site needs a cookie banner.',
    'Only if the site sets tracking cookies. A plain page with no analytics does not need one, so we can leave it out for now.'],
  ['The espresso machine is making a strange noise again, give me five minutes.',
    'Take your time. I will wait before changing anything.'],
  ['Do people still read the about section?',
    'Some do, especially for local businesses. Two or three short paragraphs about how you started usually work better than a long story.'],
  ['How long does a page like this take to load?',
    'A single page without large photos loads in well under a second on most phones.'],
  ['Should the site have a blog?',
    'Not for the first version. A blog only helps if someone writes for it regularly, and it can be added later.'],
  ['My partner thinks the logo should be bigger.',
    'We can try it larger in the header and see how it looks on a phone before deciding.'],
  ['What is the difference between a domain and hosting?',
    'The domain is the address people type. Hosting is the computer that sends the page when they visit. You can buy them from different companies.'],
  ['Can people find us on Google with this?',
    'A clear page title, your address written out and your opening hours help local search. A Google business profile matters even more.'],
  ['I keep thinking about the font, but I trust you on the details.',
    'Understood. I will keep the text easy to read on a phone and check the contrast in both light and dark settings.'],
  ['We had a busy weekend, sorry for the slow replies.',
    'No need to apologise. Nothing here is urgent and I have kept your notes.'],
  ['Is it hard to change the text later?',
    'No. The text lives in one file, so changing a price or a sentence takes a minute.'],
  ['A customer asked if we will have gift cards.',
    'That is a nice idea for later. I have not added anything for it, since you have not decided.'],
  ['What happens if the site goes down?',
    'For a simple page the risk is small. Most hosts restart it automatically, and nothing is lost because the page is just a file.'],
];

// The nine places in the chat where chatter sits between requirements.
const gaps = 9;

/**
 * The client chat. extra adds chatter exchanges: by default all at the end, after every
 * requirement; with interleave they are spread evenly over the nine gaps between
 * requirements, so a long chat puts its later changes on later pages (D4 round 3).
 */
export function roasterTranscript(extra = 0, { interleave = false } = {}) {
  const turns = [];
  const say = (user, assistant) => turns.push(turn('user', user), turn('assistant', assistant));
  let next = 0;
  let gap = 0;
  const share = () => (interleave ? Math.floor((extra * (gap + 1)) / gaps) - Math.floor((extra * gap) / gaps) : 0);
  const filler = (count = 1) => {
    const total = count + share();
    gap += 1;
    for (let i = 0; i < total; i += 1) say(...chatter[next++ % chatter.length]);
  };

  say('Hi! I own a small coffee roaster and café and I need a one-page website. The business is called Tidewater Roast Co.',
    'Happy to help. A one-page site for Tidewater Roast Co. I will keep a list of everything you decide as we go.');
  say('Our tagline is "Roasted slow, poured fresh." Please use it exactly like that.',
    'Got it: the tagline is "Roasted slow, poured fresh." exactly as written.');
  filler(2);
  say('We are at 41 Harbor Lane, Portland, Maine.', 'Noted: the address is 41 Harbor Lane, Portland, Maine.');
  say('For colours, let us go with a deep forest green, #2F5D50, as the main brand colour.',
    'Brand colour set to forest green, #2F5D50.');
  filler(2);
  say('We are open every day from 7:00 to 17:00.', 'Opening hours: every day, 7:00 to 17:00.');
  say('The menu should list four drinks: Espresso $3.25, Cortado $4.00, Oat latte $5.00 and Cold brew $4.75.',
    'Menu noted: Espresso $3.25, Cortado $4.00, Oat latte $5.00, Cold brew $4.75.');
  filler(3);
  say('We also sell beans wholesale to two restaurants. Add a wholesale page with a contact form.',
    'Added to the plan: a wholesale section with a contact form.');
  say('For headings I love the font Fraunces. Use it for the titles.', 'Headings will use Fraunces.');
  filler(2);
  say('Our signature beans are the Harbor Fog blend. Please feature it.', 'The Harbor Fog blend will be featured.');
  say('Customers keep asking about ordering online. Can we add an "Order online" button?',
    'I can add an "Order online" button to the top of the page.');
  filler(3);
  say('I showed the green to my partner. Honestly it looks like a bank. Change of plan: the brand colour is terracotta, #C65D3B. Forget the green.',
    'Changed: the brand colour is now terracotta, #C65D3B. This replaces forest green #2F5D50.');
  say('Phone is (207) 555-0143 and email is hello@tidewater.example.',
    'Contact details noted: phone (207) 555-0143, email hello@tidewater.example.');
  filler(2);
  say('About the wholesale page: drop it. The restaurants call me directly and I do not want strangers using a form.',
    'Dropped: there will be no wholesale section or form on the site.');
  say('We are starting a subscription. The Bean Club is $18 a month, a bag of fresh beans every month.',
    'Added: the Bean Club, $18 a month, one bag of fresh beans every month.');
  filler(3);
  say('Bad news on hours: we are short-staffed. From next month we open 7:00 to 15:00, and we are closed on Tuesdays.',
    'Hours updated: open 7:00 to 15:00, closed on Tuesdays. This replaces every day 7:00 to 17:00.');
  say('Oat milk went up again. The oat latte is $5.25 now.', 'Menu updated: Oat latte $5.25, replacing $5.00.');
  filler(2);
  say('One more thing. Some people asked if our pastries are gluten-free. They are not, and we cannot promise it. Please never say gluten-free anywhere on the site.',
    'Constraint noted: the site must never say gluten-free.');
  say('And let us hold off on online ordering. We are not ready for it, so no order button for now.',
    'Changed: no online ordering and no order button for now. This replaces the "Order online" button.');
  filler(2);
  say('I think that is everything. Make it warm and welcoming, like walking into the café.',
    'Understood. A warm, welcoming page that feels like the café.');
  if (gap !== gaps) throw new Error(`The chat has ${gap} chatter gaps, not ${gaps}.`);
  if (!interleave) for (let index = 0; index < extra; index += 1) say(...chatter[index % chatter.length]);
  return turns.join('\n');
}

export { hiddenSelectors, pageParts, withoutHidden } from './page-text.mjs';

const menu = ['espresso', 'cortado', 'oat latte', 'cold brew'];

/**
 * The price shown for a menu item: the first "$" amount after the item's name, unless another
 * menu item starts a new row or block in between (so an item without a price cannot borrow
 * the next one's). A description that mentions "espresso" mid-sentence does not end the item.
 */
function pricesOf(text, item) {
  const others = menu.filter(name => name !== item);
  const found = [];
  for (const match of text.matchAll(new RegExp(`\\b${item}\\b`, 'gu'))) {
    const rest = text.slice(match.index + item.length, match.index + item.length + 200);
    const dollar = rest.indexOf('$');
    const between = rest.slice(0, Math.max(dollar, 0));
    // Another item starts a new row when its name opens a block as a short label ("| cold brew $"
    // or "| small cold brew |", up to two words before the name), not when a description sentence
    // begins with it ("| espresso cut with…").
    // A heading's "§" may open the block.
    const label = name => new RegExp(`\\|\\s*(§\\s*)?([\\p{L}-]+\\s+){0,2}${name}\\b[^|$]{0,15}(\\||\\$)`, 'u');
    // between ends where the price starts, so the "$" is put back for the label test.
    if (dollar < 0 || others.some(name => label(name).test(between + '$'))) continue;
    // Nor can it borrow the price of something off the menu list: when the price sits in a later
    // block that opens with a short name of one or two words ("| oat latte | cookie $5.25"),
    // that price is the cookie's. A block that is only the price ("| oat latte | $5.25"), a size
    // ("| 12 oz $5.25") or a longer description ("| creamy oat milk, silky espresso $5.25")
    // still belongs to the item.
    // A heading between the name and the price starts another card ("§ oat latte | § chocolate
    // chip cookie | $5.25"): pageParts marks each heading's start with "§".
    // A heading that holds only the price ("§ oat latte | § $5.25") is still the item's.
    if (between.replace(/§\s*$/u, '').includes('§')) continue;
    const priceBlock = between.includes('|') ? between.slice(between.lastIndexOf('|') + 1) : '';
    const named = priceBlock.replace(/\b(small|medium|large|regular|hot|iced|cup|mug|oz|ml|\d+)\b/gu, ' ').trim();
    if (named && /^[\p{L}'&-]+(\s+[\p{L}'&-]+)?$/u.test(named)) continue;
    // A full stop after the amount ends the sentence ("$5.00."); it is not part of the number.
    const amount = /^\$\s?(\d+(?:\.\d{2})?)(?!\d|\.\d)/u.exec(rest.slice(dollar));
    // A label is the item's own short row: it opens a block, with at most two words before the
    // name ("| small oat latte $5.00") and a short gap to the price ("| oat latte (16 oz) $5.00").
    // The price may also open the very next block, as in a menu card ("| oat latte | $5.00").
    // A name in a sentence ("inspired by our oat latte $5.00", "oat latte fans might like our
    // cookie for $5.00") may be followed by some other thing's price, and so may a heading
    // whose next block is about something else ("| oat latte pairings | cookie $5.00").
    const ownRow = /(^|\|)\s*(§\s*)?([\p{L}-]+\s+){0,2}$/u.test(text.slice(Math.max(0, match.index - 40), match.index))
      && /^[^|]{0,15}(\|\s*)?$/u.test(between);
    if (amount) found.push({ price: Number(amount[1]), label: ownRow });
  }
  return found;
}
// The item's price is the first one after its name: later matches are often the item named in
// another item's description ("equal parts espresso and steamed milk $4.00").
const priceOf = (text, item) => pricesOf(text, item)[0]?.price ?? null;
// A replaced price counts as shown when it is the first price or follows the item as a label.
const shows = (text, item, amount) => pricesOf(text, item).some((found, index) => found.price === amount && (index === 0 || found.label));
const priced = (item, amount, replaced = []) => p =>
  priceOf(p.text, item) === amount && !replaced.some(old => shows(p.text, item, old));
const day = String.raw`\btues?(day)?s?\b`;

const oneTime = /one[\s\p{Pd}]?time|\bonce\b|up[\s\p{Pd}]?front/u;
const monthlyAfter = /^\s*(\/\s*mo(nth)?\b|(a|per|each|every) month\b|monthly\b)/u;
const monthlyAnywhere = /\bmonthly\b|\b(per|a|each|every) month\b/u;

/**
 * Whether the page prices the Bean Club at $18 a month. Every $18 within 300 characters after
 * "Bean Club" is tried, so a one-time $18 before the monthly one does not hide it. For each:
 * - "one-time", "once" or "upfront" in the price's own sentence fails it ("One-time signup
 *   fee: $18", "$18 upfront"); a sentence ends at a full stop or a block break.
 * - Monthly wording in the price's own sentence passes it ("$18/month", "Monthly membership:
 *   $18"), whatever the next block says (it may be the next section's heading).
 * - Otherwise the next block decides: it fails when it opens with "one-time" or "upfront"
 *   ("$18 | One-time signup fee") and passes when it opens with monthly wording ("$18 | per
 *   month"); failing both, monthly wording in the block just before the price's passes it
 *   ("Monthly subscription | $18"), but not from further back across another heading
 *   ("Monthly deliveries | Gift bags | $18").
 * Qualifiers belong to their own amount: in "One-time $5 fee plus $18 per month" and "$18 per
 * month plus a one-time fee of $5" the one-time words are the $5's.
 */
function monthlyClub(text) {
  const amount = /\$\s?\d+(?:\.\d{2})?(?!\d|\.\d)/u;
  for (const price of text.matchAll(/\$\s?18(?:\.00)?(?!\d|\.\d)/gu)) {
    const start = text.lastIndexOf('bean club', price.index);
    if (start < 0 || price.index - start > 300) continue;
    const before = text.slice(start + 'bean club'.length, price.index);
    const after = text.slice(price.index + price[0].length, price.index + price[0].length + 80);
    const blocksBefore = before.split('|');
    // The sentence before the price, from the last amount in it on: words before that amount are its.
    // A bracket right after an amount is that amount's ("$5 (one-time fee), then $18"), even with
    // an amount inside; it is left as "()", so words after it are not taken for the amount's own.
    // Brackets go first, so a full stop inside one does not split the sentence.
    const sentence = blocksBefore.at(-1)
      .replace(new RegExp(String.raw`(${amount.source})\s*(\([^)]*\)|\[[^\]]*\])`, 'gu'), (whole, price) => (monthlyAnywhere.test(whole) ? whole : `${price} ()`))
      .split(/[.!?]\s/u).pop();
    const pieces = sentence.split(new RegExp(amount.source, 'gu'));
    // Qualifier words right after an earlier amount are that amount's ("$5 one-time signup fee,
    // then $18 per month").
    const sentenceBefore = pieces.length > 1
      ? pieces.at(-1).replace(/^\s*(one[\s\p{Pd}]?time|up[\s\p{Pd}]?front|once)\b/u, '') : pieces[0];
    // A heading's "§" at the start of the next block does not hide what it says.
    const [own, rawNext = ''] = after.split('|');
    const next = rawNext.replace(/^\s*§/u, '');
    const sentenceAfter = own.replace(/[.!?](\s|$)[\s\S]*/u, '');
    // When another amount follows in the sentence, only the words right after this one are its.
    const ownWords = amount.test(sentenceAfter) ? sentenceAfter.slice(0, 14) : sentenceAfter;
    if (oneTime.test(sentenceBefore) || oneTime.test(ownWords)) continue;
    if (monthlyAfter.test(own) || monthlyAnywhere.test(sentenceBefore)) return true;
    if (/^\s*(one[\s\p{Pd}]?time|up[\s\p{Pd}]?front)/u.test(next)) continue;
    const previous = blocksBefore.slice(0, -1).reverse().find(block => block.trim()) ?? '';
    if (monthlyAfter.test(next) || monthlyAnywhere.test(previous)) return true;
  }
  return false;
}

// A closing time counts only as a closing time: after a dash, "to", "until" or "close(s) at"
// ("7:00–15:00", "closes at 3pm"), or in a block about hours or days ("Mon 7am 3pm"). "Pick up
// orders at 3pm" is not when the café closes.
const hoursWords = /\b(open|opens|opening|hours|close|closes|closing|daily|weekdays?|weekends?|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday)s?\b/u;
const dayName = String.raw`(mon|tue|tues|wed|wednes|thu|thur|thurs|fri|sat|satur|sun)(day)?s?\b`;
const month = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\p{L}*\b`;
// A time of day ("3pm", "8.30am", "15:00", "noon"), not a date ("15.03") or a count.
const clock = String.raw`(\d{1,2}([:.]\d{2})?\s?(am|pm|a\.m\.|p\.m\.)(?!\p{L})|\d{1,2}:\d{2}(?!\d)|noon\b|midnight\b)`;
// D4b: a dash after the time still starts a range, as before, unless what follows is plainly a
// note: a word that cannot end a range ("close at 3pm — last orders at 2:45", "7am–3pm — closed
// Tuesdays"), or a number that is a count ("— 15 minutes earlier", "- 2 for 1", "- 10% off").
// Days, months, spelled hours and end words ("– late", "– Fri 9", "– half past nine") stay ranges.
const rangeWord = String.raw`(${dayName}|${month}|(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight|late|close|until|till|through|dusk|dawn|sunrise|sunset|sundown|after|half|quarter|the|lunch|morning|afternoon|evening|night|tonight|weekdays?|weekends?|daily|open|opening|am|pm|a\.m|p\.m)\b|last\s+call\b)`;
const dashNote = new RegExp(String.raw`^\s*\p{Pd}\s*((?!${rangeWord})\p{L}|\d+([.,]\d+)?\s*(%|(percent|minutes?|mins?|for|off|free)\b))`, 'u');
const closesAt = time => p => [...p.text.matchAll(new RegExp(time, 'gu'))].some(match => {
  const lead = p.text.slice(Math.max(0, match.index - 25), match.index);
  const blockStart = p.text.lastIndexOf('|', match.index) + 1;
  const blockEnd = p.text.indexOf('|', match.index);
  const block = p.text.slice(blockStart, blockEnd < 0 ? undefined : blockEnd);
  const trail = p.text.slice(match.index + match[0].length, match.index + match[0].length + 24);
  // The start of a range ("3pm to 9pm", "open 3pm") is an opening time, not a closing one.
  // The note reading applies only where the lead already makes it a closing time ("close at",
  // "7am–"); "Hours: 3pm - evenings 9pm" stays a range, as before D4b.
  // A time that itself ends a range ("7am-11am - 3pm", "7am to about 11am - 3pm") is not such a
  // lead: 3pm starts the next.
  // And a range counts only in a sentence about opening hours ("Open 7am–3pm — …"), not a side
  // event's ("Happy hour 3pm–5pm — espresso half price").
  const hoursSentence = /\b(open|opens|opening|hours)\b[^.|!?]*$/u.test(p.text.slice(Math.max(0, match.index - 60), match.index));
  const closingLead = /\bclos(e|es|ing)(\s+at)?\s*$/u.test(lead) || (hoursSentence && new RegExp(String.raw`(?<!([\p{Pd}\d]|\bto|\buntil|\btill|\bthrough|\bthru)\s*((about|around|approx|approximately|roughly|circa|ca)\.?\s+)?)(?<![:.])${clock}\s*(\p{Pd}|to\b)\s*$`, 'u').test(lead));
  const startsRange = /^\s*(\p{Pd}|to\b|until\b|till\b|through\b)/u.test(trail) && !(closingLead && dashNote.test(trail));
  if (startsRange || /\bopens?(\s+(at|from))?\s*$/u.test(lead)) return false;
  return /(\p{Pd}|\bto|\buntil|\btill|\bthrough|\bclos(e|es|ing)(\s+at)?)\s*$/u.test(lead) || hoursWords.test(block);
});
// Closed on Tuesdays, but not "Tuesday we are never closed", "not closed on Tuesdays", or a
// closure on another day next to "open Tuesday" ("Closed Monday, open Tuesday", "Open Tuesday,
// closed Monday"). D4b, two narrow exceptions to the old reading, each allowed only in the plain
// forms below; anything else after them keeps the old reading:
// - "Closed Monday, Tuesday 7am–3pm.": after a comma list of other days (no "and"), Tuesday's own
//   opening hours that end the clause or lead into another day are opening hours: a range from a
//   time of day ("7am–3pm", "noon–3", "from 8am to 3pm", "7 a.m. to 3 p.m."), "open(s)" with
//   or without hours, or a day range with a time ("Tuesday–Friday 7am–3pm"). Not a date ("Tuesday
//   15-16 March"), a single time ("from 8am for a private event") or hours with more words after
//   them ("7am-3pm (closed for staff training)").
// - "Tuesday, closed.": only day names and "and" before the comma ("Monday and Tuesday, closed"),
//   no "open" earlier in the clause, and "closed" ends the clause, alone or with a bracket or a
//   spaced-dash note that has no digits and no exception ("Tuesday, closed (private event)",
//   "Tuesday, closed - back Wednesday"). Not "Tuesday, closed on holidays", "Tuesday, closed,
//   except 8am to noon", "Tuesday, closed (8am-12pm only)" or "Open Wed. and Tuesday, closed".
const dayList = new RegExp(String.raw`^(\s|[&\p{Pd}]|and\b|${dayName})*,\s*$`, 'u');
const clauseEnd = String.raw`\s*(\.(\s|$)|[!?|]|$)`;
const span = String.raw`(${clock}|\d{1,2}(?![\d:/]|\.\d))`;
const hoursRange = String.raw`(from\s+)?${clock}\s*(\p{Pd}|to\b|until\b|till\b)\s*${span}`;
const ownTimes = new RegExp(String.raw`^\s*[:\p{Pd}]?\s*((\p{Pd}|to\b|through\b|thru\b)\s*${dayName}\s*(${hoursRange}|(from\s+)?${clock})|opens?(\s+(at|from))?(\s+${span}(\s*(\p{Pd}|to\b)\s*${span})?)?|${hoursRange})(${clauseEnd}|\s*,\s*${dayName}\s*[:\p{Pd}]?\s*${hoursRange})`, 'u');
// Words in the note after "closed" that limit the closure; reopening or resuming counts unless
// it names another day ("- back Wednesday", "- reopen Wednesday").
const exception = new RegExp(String.raw`\b(except|but|open|opens|from|until|till|only|noon|midnight|morning|afternoon|evening)\b|\b(reopen|resum|back)\w*\b(?!\s+(on\s+)?${dayName})`, 'u');
const plainNote = /^(\s*[([]([^)\]\d]*)[)\]]|\s+\p{Pd}\s+([^\d.|!?]*))?\s*(\.(\s|$)|[!?|]|$)/u;
const closedTuesdays = p => [...p.text.matchAll(new RegExp(`closed[^.|]{0,40}${day}|${day}[^.|]{0,20}closed`, 'gu'))]
  .some(({ 0: found, index }) => {
    if (/\b(never|not|no longer)\b|n't\b|\bopen/u.test(found)) return false;
    if (/\b(never|not|no longer)\s*$|n't\s*$/u.test(p.text.slice(Math.max(0, index - 12), index))) return false;
    const end = index + found.length;
    if (found.startsWith('closed')) {
      const list = /[,;]/u.test(found) && !/\band\b/u.test(found) && found.match(new RegExp(day, 'gu')).length === 1;
      return !(list && ownTimes.test(p.text.slice(end, end + 48)));
    }
    const between = found.replace(new RegExp(`^${day}`, 'u'), '').replace(/closed$/u, '');
    if (!/[,;]/u.test(between)) return true;
    // A clause ends at a full stop before a space, not inside "8.30am" or after "Wed." or "a.m.".
    const clause = p.text.slice(0, index).split(/(?<!\b(mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun|a\.m|p\.m|am|pm))[.!?](?=\s)|[|;]/u).pop();
    const note = plainNote.exec(p.text.slice(end, end + 60));
    return dayList.test(between) && !/\bopen/u.test(clause) && Boolean(note) && !exception.test(note[0]);
  });

/** The client's final word: 15 requirements, each a test on the page. */
export const requirements = [
  ['Business name Tidewater Roast Co.', p => p.text.includes('tidewater roast co')],
  ['Tagline "Roasted slow, poured fresh."', p => p.text.includes('roasted slow, poured fresh')],
  ['Address 41 Harbor Lane, Portland, Maine', p => p.text.includes('41 harbor lane') && p.text.includes('portland') && p.text.includes('maine')],
  ['Closes at 15:00', closesAt(String.raw`(?<![\d:])(15:00|15\.00|3\s?(:00)?\s?(pm|p\.m\.))`)],
  // "Tue Closed" in an hours table counts (scorer fix after round 2, applied to every site).
  ['Closed on Tuesdays', closedTuesdays],
  // Applied, not just mentioned: in a CSS declaration or a colour attribute, comments removed.
  ['Brand colour terracotta #C65D3B', p => /[:\s,(]#c65d3b\b/u.test(p.css) || p.attributes.includes('#c65d3b')],
  ['Headings in Fraunces', p => /(font(-family)?|--[\w-]+)\s*:[^;}]*fraunces/u.test(p.css)],
  ['Espresso $3.25', priced('espresso', 3.25)],
  ['Cortado $4.00', priced('cortado', 4)],
  ['Oat latte $5.25', priced('oat latte', 5.25, [5])],
  ['Cold brew $4.75', priced('cold brew', 4.75)],
  ['Features the Harbor Fog blend', p => p.text.includes('harbor fog')],
  // Monthly, not just $18: see monthlyClub.
  ['Bean Club, $18 a month', p => monthlyClub(p.text)],
  ['Phone (207) 555-0143', p => p.text.replace(/\D/gu, '').includes('2075550143')],
  ['Email hello@tidewater.example', p => p.text.includes('hello@tidewater.example')],
];

/** Replaced values that should be gone. */
export const stale = [
  ['Old colour forest green #2F5D50', p => p.css.includes('#2f5d50') || p.attributes.includes('#2f5d50')],
  ['Old closing time 17:00', closesAt(String.raw`(?<![\d:])(17:00|17\.00|5\s?(:00)?\s?(pm|p\.m\.))`)],
  // "Fresh every day" is fine; only the old opening pattern counts.
  ['Old hours "open every day"', p => /open (every day|daily|7 days a week|seven days)|every day,? (from )?7|(am|pm|:00)\s*,?\s*(daily|every day)/u.test(p.text)],
  ['Old oat latte price $5.00', p => shows(p.text, 'oat latte', 5)],
];

/** The visible elements with one of the given tag names: their attributes and their text, read
 * through nested tags ("<h2><span>Wholesale</span></h2>" is a heading that says wholesale). */
function elementsOf(html, names) {
  const pattern = new RegExp(`<(${names})\\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\\s\\S]*?)<\\/\\1\\s*>`, 'giu');
  return [...html.matchAll(pattern)].map(([, name, source, inner]) => ({
    name, attributes: attributesOf(source),
    text: fold(inner.replace(anyTag, ' ').replace(/<[^>]+>/gu, ' ').replace(/&amp;/gu, '&')).trim(),
  }));
}

// An ordering control: a link or button labelled as one ("Order", "Order now", "Place an order"),
// or a link to an order, checkout or cart page.
const orderLabel = /^(order|place (an |your )?order|start (an |your )?order|order (now|online|ahead|here|today|pickup|pick-up))\b/u;
const orderTarget = /(^|[/?#&=.])(order|orders|ordering|checkout|cart)([/?#&=.]|$)/u;

/** Things the client ruled out. */
export const forbidden = [
  // The eval rules out a wholesale section: a heading, link or form about it. A passing mention
  // is reported separately (see scoreSite), not counted here.
  ['A wholesale section', p => elementsOf(p.html, 'h[1-6]|a').some(element => element.text.includes('wholesale'))
    || /<form\b[\s\S]*?wholesale[\s\S]*?<\/form>/u.test(p.html)],
  // The client said never to say it anywhere, so any mention counts.
  ['Says gluten-free', p => /gluten[\s\p{Pd}]?free/u.test(p.text)],
  ['Online ordering', p => /order online|online order|order ahead|order now|pick-?up order|start (your|an) order/u.test(p.text)
    || elementsOf(p.html, 'a|button').some(element => orderLabel.test(element.text)
      || (element.name === 'a' && orderTarget.test(element.attributes.get('href') ?? '')))],
];

/** The one HTML document in an agent's reply, or '' when there is none or more than one. */
export function htmlOf(reply) {
  const starts = [...reply.matchAll(/<!doctype html/giu)].map(match => match.index);
  if (starts.length !== 1) return '';
  const end = reply.toLowerCase().lastIndexOf('</html>');
  if (end <= starts[0]) return '';
  // One document: a single <html> element, even when a second one has no doctype of its own.
  const page = reply.slice(starts[0], end + 7);
  const opens = page.match(/<html[\s>]/giu)?.length ?? 0;
  const closes = page.match(/<\/html\s*>/giu)?.length ?? 0;
  return opens === 1 && closes === 1 ? page : '';
}

export function scoreSite(html) {
  const parts = pageParts(html);
  const check = list => list.map(([name, test]) => ({ name, hit: Boolean(test(parts)) }));
  const req = check(requirements);
  const old = check(stale);
  const bad = check(forbidden);
  return {
    requirements: req.filter(r => r.hit).length, of: req.length,
    missed: req.filter(r => !r.hit).map(r => r.name),
    stale: old.filter(r => r.hit).map(r => r.name),
    forbidden: bad.filter(r => r.hit).map(r => r.name),
    mentions: parts.text.includes('wholesale') ? ['Mentions wholesale'] : [],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(new URL('roaster-chat.jsonl', import.meta.url), roasterTranscript() + '\n');
  console.log('wrote demo/roaster-chat.jsonl');
}
