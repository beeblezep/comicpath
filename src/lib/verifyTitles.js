/* ============================================================
   Title check — confirms each title the model named was really
   published, so made-up titles don't reach the map. Cheapest and
   most direct sources first; ComicVine, which the rest of the app
   needs, only when they can't confirm a title:

   1. Collected editions: the ISBN on Open Library (one request for
      the whole answer), then the title on Google Books, then on
      Open Library's search.
   2. The issue runs the title holds ("Amanda Waller #1-6"): Metron,
      then ComicVine.

   Book catalogs and Metron can only confirm: their gaps mean a miss
   proves nothing. A title is dropped only when ComicVine, listing
   every volume of that name, has none with those issues.
   ============================================================ */

import { SourceUnavailable, cleanIsbn, googleBooksByTitle, openLibraryByIsbn, openLibraryByTitle, sameBook } from './books.js';
import { getIssueYear, listVolumesByName, searchVolumes } from './comicvine.js';
import { MetronUnavailable, findIssues } from './metron.js';
import { normalizeTitle } from './model.js';

// verified: a source confirmed it. contradicted: ComicVine has every volume of
// that series' name and none holds those issues. unchecked: nothing could
// confirm or rule it out, so the title is kept.
export const VERIFY = { verified: 'verified', contradicted: 'contradicted', unchecked: 'unchecked' };

const MAX_RUNS = 2;
const MAX_CANDIDATES = 3;
const CONCURRENCY = 4;
const YEAR_SLACK = 1;

// Runs ComicVine names in ways that don't follow the series ("Batman Annual",
// "Batman: Black & White Special"): no answer about them counts against a title.
const UNRELIABLE_RUN = /\b(annual|special|one[- ]shot|giant|80[- ]page|free comic book day|fcbd|preview|sketchbook)\b/i;

const searchCache = new Map();
const issueCache = new Map();
const metronCache = new Map();
const bookCache = new Map();

// ComicVine allows about 200 requests an hour per kind of lookup and Metron
// 20 a minute, and a search checks every title, so answers are kept a week in
// localStorage as well.
const STORE_KEY = 'comicpath.title-check.v1';
const STORE_TTL = 7 * 24 * 60 * 60 * 1000;
const STORE_MAX = 500;

function readStore() {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) || '{}');
  } catch {
    return {};
  }
}

function remember(key, value) {
  try {
    const now = Date.now();
    const entries = Object.entries({ ...readStore(), [key]: { at: now, value } })
      .filter(([, e]) => now - e.at < STORE_TTL)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, STORE_MAX);
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or unavailable: the in-memory cache still holds it.
  }
}

function cached(cache, key, load) {
  if (!cache.has(key)) {
    const stored = readStore()[key];
    const promise = stored && Date.now() - stored.at < STORE_TTL
      ? Promise.resolve(stored.value)
      : load().then((value) => { remember(key, value); return value; });
    cache.set(key, promise.catch((err) => { cache.delete(key); throw err; }));
  }
  return cache.get(key);
}

function years(year) {
  const found = String(year || '').match(/\d{4}/g)?.map(Number) || [];
  if (found.length === 0) return null;
  return { from: Math.min(...found), to: Math.max(...found) };
}

// "Batman #404-407, #410; Detective Comics (2016) #1000" →
// [{ series: 'Batman', first: '404' }, { series: 'Batman', first: '410' }, { series: 'Detective Comics', first: '1000' }]
export function parseRuns(text) {
  const runs = [];
  let series = '';
  for (const part of String(text || '').split(/[,;+]|\band\b/i)) {
    const m = part.match(/^\s*(.*?)\s*#\s*(\d+(?:\.\d+)?)/);
    if (!m) continue;
    const name = m[1]
      .replace(/\(\s*\d{4}\s*(?:[-–]\s*\d{0,4})?\s*\)/g, '')
      .replace(/\bvol(?:ume)?\.?\s*\d+\b/gi, '')
      .replace(/[\s:–-]+$/, '')
      .trim();
    if (name) series = name;
    if (!series) continue;
    runs.push({ text: part.trim(), series, first: m[2] });
  }
  return runs;
}

function runsOf(node) {
  const fromCollects = (node.collects || []).flatMap((c) => parseRuns(c.issues));
  const runs = fromCollects.length > 0 ? fromCollects : parseRuns(node.issues);
  const seen = new Set();
  return runs.filter((r) => {
    const key = `${normalizeTitle(r.series)}#${r.first}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_RUNS);
}

// Volumes that could be the run's series: the same name, or a name that holds
// it ("Task Force VII" is "Absolute Power: Task Force VII"). Exact names first,
// then the publisher asked about, then the volume that started nearest the year.
function candidates(volumes, series, publisher, span) {
  const want = normalizeTitle(series);
  const pub = normalizeTitle(publisher);
  const score = (v) => {
    const name = normalizeTitle(v.name);
    return (name === want ? 0 : 10)
      + (pub && normalizeTitle(v.publisher).includes(pub) ? 0 : 5)
      + (span && v.startYear ? Math.min(4, Math.abs(span.from - Number(v.startYear)) / 10) : 0);
  };
  return volumes
    .filter((v) => v.name && normalizeTitle(v.name).includes(want))
    // A volume that started after the title's last year can't hold it.
    .filter((v) => !span || !v.startYear || Number(v.startYear) <= span.to + YEAR_SLACK)
    .sort((a, b) => score(a) - score(b))
    .slice(0, MAX_CANDIDATES);
}

// Volumes that could hold the run: every volume with the name in it when
// ComicVine lists them all, plus the keyword search, which finds the main
// volumes of names too common to list ("Batman").
async function volumesFor(series) {
  const key = normalizeTitle(series);
  const [listed, searched] = await Promise.all([
    cached(searchCache, `list:${key}`, () => listVolumesByName(series)),
    cached(searchCache, `search:${key}`, () => searchVolumes(series, 10)).catch(() => []),
  ]);
  const byId = new Map([...listed.volumes, ...searched].map((v) => [v.id, v]));
  return { volumes: [...byId.values()], complete: listed.complete };
}

function inSpan(year, span) {
  return year >= span.from - YEAR_SLACK && year <= span.to + YEAR_SLACK;
}

// ComicVine's answer for one run.
async function checkRunOnComicVine(run, span, publisher) {
  if (UNRELIABLE_RUN.test(run.series)) return { ...run, source: 'comicvine', status: VERIFY.unchecked, reason: 'ComicVine files annuals and specials under their own names' };
  const { volumes, complete } = await volumesFor(run.series);
  const found = candidates(volumes, run.series, publisher, span);
  for (const v of found) {
    const match = `${v.name} (${v.startYear || '?'})`;
    // A series that started in the title's years and runs at least that far
    // holds the issue: no need to look it up.
    if (span && inSpan(Number(v.startYear), span) && Number(v.issueCount) >= Number(run.first)) {
      return { ...run, source: 'comicvine', status: VERIFY.verified, match: `${match}, ${v.issueCount} issues` };
    }
    const year = await cached(issueCache, `issue:${v.id}#${run.first}`, () => getIssueYear(v.id, run.first));
    if (year === null) continue;
    if (!span || !year || inSpan(year, span)) {
      return { ...run, source: 'comicvine', status: VERIFY.verified, match: `${match} #${run.first}${year ? `, ${year}` : ''}` };
    }
  }
  const near = found.map((v) => `${v.name} (${v.startYear || '?'}, ${v.issueCount ?? '?'} issues)`).join('; ');
  const reason = near
    ? `no issue #${run.first}${span ? ` from around ${span.from === span.to ? span.from : `${span.from}-${span.to}`}` : ''} in ${near}`
    : `no series named "${run.series}"`;
  // Only a full list of the volumes with that name can show a title isn't there.
  return complete
    ? { ...run, source: 'comicvine', status: VERIFY.contradicted, reason }
    : { ...run, source: 'comicvine', status: VERIFY.unchecked, reason: `${reason}, but ComicVine has too many volumes named "${run.series}" to look through them all` };
}

// Metron's answer for one run: verified, or null when it can't confirm it.
async function checkRunOnMetron(run, span) {
  const want = normalizeTitle(run.series);
  const issues = await cached(metronCache, `metron:${want}#${run.first}`, () => findIssues(run.series, run.first));
  // As on ComicVine, a series of exactly that name speaks for it when there is
  // one: "Justice League #7" is not "Justice League Unlimited #7".
  const exact = issues.filter((i) => normalizeTitle(i.series) === want);
  const named = exact.length > 0 ? exact : issues.filter((i) => normalizeTitle(i.series).includes(want));
  const hit = named.find((i) => !span || !i.year || inSpan(i.year, span));
  return hit
    ? { ...run, source: 'metron', status: VERIFY.verified, match: `${hit.series} (${hit.yearBegan || '?'}) #${hit.number}${hit.year ? `, ${hit.year}` : ''}` }
    : null;
}

async function checkRun(run, span, publisher) {
  let metronNote = '';
  try {
    const confirmed = await checkRunOnMetron(run, span);
    if (confirmed) return confirmed;
    metronNote = 'not on Metron';
  } catch (err) {
    metronNote = err instanceof MetronUnavailable ? `Metron skipped: ${err.message}` : `Metron lookup failed: ${err.message}`;
  }
  const result = await checkRunOnComicVine(run, span, publisher);
  return result.status === VERIFY.verified ? result : { ...result, reason: `${result.reason} (${metronNote})` };
}

// Whether a catalog's book is the edition: the same title, from the publisher
// asked about when both are known, and not published before its first issues
// (so a 1996 novel named "Absolute Power" isn't the 2024 event).
function bookFits(node, b, span, publisher) {
  if (!sameBook(node.title, b.title)) return false;
  if (span && Number(b.year) && Number(b.year) < span.from - YEAR_SLACK) return false;
  const pub = normalizeTitle(publisher).replace(/comics?$/, '');
  if (pub && b.publisher && !normalizeTitle(b.publisher).includes(pub)) return false;
  return true;
}

// ISBNs of English-language books start 978-0, 978-1 or 979-8. A translation
// confirms the story exists, but its ISBN is no use to this reader.
function englishIsbn(isbn) {
  return /^(97[89])?[018]/.test(isbn) && (isbn.length === 10 || /^(978[01]|9798)/.test(isbn));
}

function describeBook(b) {
  return `"${b.title}"${b.publisher || b.year ? ` (${[b.publisher, b.year].filter(Boolean).join(', ')})` : ''}${b.isbn ? `, ISBN ${b.isbn}` : ''}`;
}

// The book catalogs' answers for a collected edition: a list of checks, the
// last of them verified when one confirmed it.
async function checkBook(node, span, publisher, byIsbn) {
  const checks = [];
  const isbn = cleanIsbn(node.isbn);
  if (isbn) {
    const b = byIsbn.get(isbn);
    if (b && bookFits(node, b, span, publisher)) {
      return [{ text: `ISBN ${isbn}`, source: 'openlibrary', status: VERIFY.verified, match: describeBook(b), isbn }];
    }
    checks.push({
      text: `ISBN ${isbn}`,
      source: 'openlibrary',
      status: VERIFY.unchecked,
      reason: byIsbn.unavailable ? `Open Library skipped: ${byIsbn.unavailable}` : b ? `that ISBN is ${describeBook(b)}` : 'not on Open Library',
    });
  }
  const searches = [
    ['googlebooks', 'Google Books', googleBooksByTitle],
    ['openlibrary', 'Open Library', openLibraryByTitle],
  ];
  for (const [source, label, search] of searches) {
    try {
      const books = await cached(bookCache, `${source}:${normalizeTitle(node.title)}`, () => search(node.title));
      const fits = books.filter((x) => bookFits(node, x, span, publisher));
      const b = fits.find((x) => englishIsbn(cleanIsbn(x.isbn))) || fits[0];
      if (b) {
        const isbn = cleanIsbn(b.isbn);
        checks.push({ text: `Title on ${label}`, source, status: VERIFY.verified, match: describeBook(b), ...(englishIsbn(isbn) ? { isbn } : {}) });
        return checks;
      }
      checks.push({ text: `Title on ${label}`, source, status: VERIFY.unchecked, reason: 'no edition with this title' });
    } catch (err) {
      checks.push({ text: `Title on ${label}`, source, status: VERIFY.unchecked, reason: `${label} skipped: ${err.message}` });
    }
  }
  return checks;
}

function isCollected(node) {
  return Boolean(node.edition || node.isbn || node.collects?.length);
}

export async function verifyNode(node, publisher, byIsbn = new Map()) {
  const span = years(node.year);
  const checks = isCollected(node) ? await checkBook(node, span, publisher, byIsbn) : [];
  const confirmed = checks.find((c) => c.status === VERIFY.verified);
  if (confirmed) return { status: VERIFY.verified, checks, ...(confirmed.isbn ? { isbn: confirmed.isbn } : {}) };

  const runs = runsOf(node);
  if (runs.length === 0) return { status: VERIFY.unchecked, reason: 'No issue numbers to look up', checks };
  const runChecks = [];
  for (const run of runs) {
    try {
      runChecks.push(await checkRun(run, span, publisher));
    } catch (err) {
      runChecks.push({ ...run, status: VERIFY.unchecked, reason: `Lookup failed: ${err.message}` });
    }
  }
  // Book catalogs can't rule a title out, so the verdict rests on the runs.
  const status = runChecks.some((r) => r.status === VERIFY.verified) ? VERIFY.verified
    : runChecks.every((r) => r.status === VERIFY.contradicted) ? VERIFY.contradicted
      : VERIFY.unchecked;
  return { status, checks: [...checks, ...runChecks] };
}

// Every ISBN in the answer, looked up in one request (cached ones skipped).
async function lookUpIsbns(rawNodes) {
  const isbns = [...new Set(rawNodes.map((n) => cleanIsbn(n.isbn)).filter(Boolean))];
  const byIsbn = new Map();
  const missing = [];
  for (const isbn of isbns) {
    const stored = readStore()[`isbn:${isbn}`];
    if (stored && Date.now() - stored.at < STORE_TTL) {
      if (stored.value) byIsbn.set(isbn, stored.value);
    } else missing.push(isbn);
  }
  if (missing.length === 0) return byIsbn;
  try {
    const found = await openLibraryByIsbn(missing);
    for (const isbn of missing) {
      remember(`isbn:${isbn}`, found.get(isbn) || null);
      if (found.has(isbn)) byIsbn.set(isbn, found.get(isbn));
    }
  } catch (err) {
    byIsbn.unavailable = err instanceof SourceUnavailable ? err.message : `lookup failed: ${err.message}`;
  }
  return byIsbn;
}

async function pool(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  }));
  return out;
}

// Checks raw model titles ({ title, year, issues, collects, category }) and
// splits them. A contradicted title is dropped unless it names a seed, or
// dropping it would leave no essential title: those stay, flagged.
// Returns { kept, dropped }, each kept title carrying `verify`.
export async function verifyTitles(rawNodes, { publisher = '', seedNames = [], keepEssential = true } = {}) {
  const seeds = new Set(seedNames.map(normalizeTitle));
  const byIsbn = await lookUpIsbns(rawNodes);
  const results = await pool(rawNodes, CONCURRENCY, (n) => verifyNode(n, publisher, byIsbn));
  // A catalog's ISBN replaces the model's: it is the one that was checked.
  const withResults = rawNodes.map((n, i) => ({ ...n, ...(results[i].isbn ? { isbn: results[i].isbn } : {}), verify: results[i] }));

  const isEssential = (n) => String(n.category ?? n.tier ?? '').toLowerCase().trim() === 'essential';
  const drop = new Set(withResults
    .filter((n) => n.verify.status === VERIFY.contradicted && !seeds.has(normalizeTitle(n.title))));
  if (keepEssential && withResults.some(isEssential) && withResults.every((n) => !isEssential(n) || drop.has(n))) {
    for (const n of withResults) if (isEssential(n)) drop.delete(n);
  }

  const kept = withResults.filter((n) => !drop.has(n));
  const dropped = withResults.filter((n) => drop.has(n)).map((n) => ({
    kind: 'title',
    text: n.title,
    reason: `Not found (${n.verify.checks.map((r) => `${r.text}: ${r.reason}`).join('; ')})`,
  }));
  return { kept, dropped };
}
