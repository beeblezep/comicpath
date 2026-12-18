/* ============================================================
   Book catalogs — Open Library and Google Books, used to check
   that a collected edition the model named was really published.
   Both are proxied (api/openlibrary.js, api/googlebooks.js).
   ============================================================ */

const OPEN_LIBRARY = '/api/openlibrary';
const GOOGLE_BOOKS = '/api/googlebooks';

// A source that refuses (no quota left, no key, down) is skipped for the rest
// of the session instead of being asked again for every title.
const off = new Set();

export class SourceUnavailable extends Error {}

async function getJson(source, url) {
  if (off.has(source)) throw new SourceUnavailable(`${source} unavailable`);
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new SourceUnavailable(`${source}: ${err.message}`);
  }
  if (res.status === 403 || res.status === 429 || res.status === 401 || res.status >= 500) {
    off.add(source);
    throw new SourceUnavailable(`${source} refused (${res.status})`);
  }
  if (!res.ok) throw new Error(`${source} ${res.status}`);
  return res.json();
}

// "978-1-77951-751-7" → "9781779517517"; anything that isn't an ISBN → ''.
export function cleanIsbn(value) {
  const s = String(value || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  return /^(97[89]\d{10}|\d{9}[\dX])$/.test(s) ? s : '';
}

function book(title, subtitle, publisher, year, isbn) {
  return { title: [title, subtitle].filter(Boolean).join(': '), publisher: publisher || '', year: year || '', isbn: isbn || '' };
}

// Looks up many ISBNs in one request. Returns Map isbn → book (missing ones absent).
export async function openLibraryByIsbn(isbns) {
  const list = [...new Set(isbns.map(cleanIsbn).filter(Boolean))];
  const found = new Map();
  for (let i = 0; i < list.length; i += 20) {
    const chunk = list.slice(i, i + 20);
    const params = new URLSearchParams({ bibkeys: chunk.map((n) => `ISBN:${n}`).join(','), format: 'json', jscmd: 'data' });
    const data = await getJson('openlibrary', `${OPEN_LIBRARY}/api/books?${params}`);
    for (const isbn of chunk) {
      const b = data[`ISBN:${isbn}`];
      if (b) found.set(isbn, book(b.title, b.subtitle, b.publishers?.[0]?.name, String(b.publish_date || '').match(/\d{4}/)?.[0], isbn));
    }
  }
  return found;
}

export async function openLibraryByTitle(title) {
  const params = new URLSearchParams({ q: title, limit: '8', fields: 'title,subtitle,publisher,first_publish_year,isbn' });
  const data = await getJson('openlibrary', `${OPEN_LIBRARY}/search.json?${params}`);
  return (data.docs || []).map((d) => book(d.title, d.subtitle, d.publisher?.[0], d.first_publish_year, d.isbn?.find((n) => n.length === 13) || d.isbn?.[0]));
}

export async function googleBooksByTitle(title) {
  const params = new URLSearchParams({ q: `intitle:${title}`, maxResults: '8', printType: 'books' });
  const data = await getJson('googlebooks', `${GOOGLE_BOOKS}/volumes?${params}`);
  return (data.items || []).map((item) => {
    const v = item.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const isbn = ids.find((x) => x.type === 'ISBN_13')?.identifier || ids.find((x) => x.type === 'ISBN_10')?.identifier;
    return book(v.title, v.subtitle, v.publisher, String(v.publishedDate || '').slice(0, 4), isbn);
  });
}

/* ── Title matching ───────────────────────────────────────── */

const FILLER = new Set(['the', 'a', 'an', 'of', 'and', 'vol', 'volume', 'book', 'tpb', 'hc', 'edition', 'deluxe', 'omnibus', 'collection', 'complete', 'tp']);
const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };

function words(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w));
}

// Whether a catalog's book is the edition the model named:
// - nearly all the model's words are in the book's title, so "Amanda Waller:
//   The Wall" is not "Amanda Waller";
// - the volume numbers agree both ways, so Vol. 1 is not Vol. 2;
// - the book adds no words of its own unless the model named a volume, whose
//   subtitle it may leave out ("World's Finest Vol. 1" is "…Vol. 1: The Devil
//   Nezha"), so "Absolute Power" is not "Absolute Power: Origins".
export function sameBook(modelTitle, bookTitle) {
  const want = words(modelTitle).map((w) => ROMAN[w] || w);
  const haveList = words(bookTitle).map((w) => ROMAN[w] || w);
  const have = new Set(haveList);
  if (want.length === 0 || have.size === 0) return false;
  const numbers = (list) => list.filter((w) => /^\d+$/.test(w));
  const wantSet = new Set(want);
  if (!numbers(want).every((w) => have.has(w)) || !numbers(haveList).every((w) => wantSet.has(w))) return false;
  if (want.filter((w) => have.has(w)).length / want.length < 0.8) return false;
  return numbers(want).length > 0 || haveList.every((w) => wantSet.has(w));
}
