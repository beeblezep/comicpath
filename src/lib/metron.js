/* ============================================================
   Metron (metron.cloud) — a community comics database, used to
   check single-issue runs before falling back to ComicVine.
   Proxied by api/metron.js, which adds the API token. Metron
   allows about 20 requests a minute and 5,000 a day.
   ============================================================ */

const BASE = '/api/metron';

// After a refusal (no token: 401/503; over the limit: 429) Metron is left
// alone until this time, and ComicVine answers instead.
let restUntil = 0;
let restReason = '';

export class MetronUnavailable extends Error {}

async function metronFetch(path) {
  if (Date.now() < restUntil) throw new MetronUnavailable(restReason);
  let res;
  try {
    res = await fetch(`${BASE}${path}`);
  } catch (err) {
    throw new MetronUnavailable(err.message);
  }
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after')) || 60;
    restUntil = Date.now() + wait * 1000;
    restReason = `over Metron's rate limit, paused for ${wait}s`;
    throw new MetronUnavailable(restReason);
  }
  if (res.status === 401 || res.status === 403 || res.status === 503) {
    restUntil = Infinity;
    restReason = `Metron refused (${res.status}): is METRON_API_TOKEN set?`;
    throw new MetronUnavailable(restReason);
  }
  if (!res.ok) throw new Error(`Metron ${res.status}`);
  return res.json();
}

// Issues numbered `number` in series whose name holds `seriesName`:
// [{ number, year, series, yearBegan }].
export async function findIssues(seriesName, number) {
  const params = new URLSearchParams({ series_name: seriesName, number: String(number) });
  const data = await metronFetch(`/issue/?${params}`);
  return (data.results || [])
    // Checked here too, in case the number filter is ever ignored.
    .filter((i) => String(i.number) === String(number))
    .map((i) => ({
      number: String(i.number),
      year: parseInt(String(i.store_date || i.cover_date || '').slice(0, 4), 10) || 0,
      series: i.series?.name || '',
      yearBegan: i.series?.year_began || null,
    }));
}
