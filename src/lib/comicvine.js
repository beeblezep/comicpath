const BASE = '/api/comicvine';

async function cvFetch(path) {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`ComicVine ${res.status}: ${body.error || res.statusText}`);
  }
  const json = await res.json();
  if (json.error !== 'OK' && json.status_code !== 1) {
    throw new Error(`ComicVine error: ${json.error}`);
  }
  return json;
}

async function searchCharacter(query) {
  const params = new URLSearchParams({
    query,
    resources: 'character',
    limit: '5',
    field_list: 'id,name,deck,publisher,first_appeared_in_issue,image',
  });
  const json = await cvFetch(`/search/?${params}`);
  return (json.results || []).map((c) => ({
    id: c.id,
    name: c.name,
    deck: c.deck,
    publisher: c.publisher?.name ?? null,
    firstIssue: c.first_appeared_in_issue?.name ?? null,
    image: c.image?.small_url ?? null,
  }));
}

async function getCharacterDetails(id) {
  const fields = [
    'id', 'name', 'deck', 'description', 'publisher',
    'first_appeared_in_issue', 'volume_credits', 'story_arc_credits',
  ].join(',');
  const json = await cvFetch(`/character/4005-${id}/?field_list=${fields}`);
  const r = json.results;
  return {
    id: r.id,
    name: r.name,
    deck: r.deck,
    publisher: r.publisher?.name ?? null,
    firstIssue: r.first_appeared_in_issue?.name ?? null,
    volumes: (r.volume_credits || []).slice(0, 20).map((v) => ({
      id: v.id,
      name: v.name,
    })),
    storyArcs: (r.story_arc_credits || []).slice(0, 15).map((a) => ({
      id: a.id,
      name: a.name,
    })),
  };
}

async function getVolumeDetails(ids) {
  const capped = ids.slice(0, 10);
  const results = await Promise.all(
    capped.map(async (id) => {
      try {
        const fields = 'id,name,deck,start_year,count_of_issues,publisher';
        const json = await cvFetch(`/volume/4050-${id}/?field_list=${fields}`);
        const v = json.results;
        return {
          id: v.id,
          name: v.name,
          deck: v.deck,
          startYear: v.start_year,
          issueCount: v.count_of_issues,
          publisher: v.publisher?.name ?? null,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

async function getStoryArcDetails(ids) {
  const capped = ids.slice(0, 8);
  const results = await Promise.all(
    capped.map(async (id) => {
      try {
        const fields = 'id,name,deck,publisher';
        const json = await cvFetch(`/story_arc/4045-${id}/?field_list=${fields}`);
        const a = json.results;
        return {
          id: a.id,
          name: a.name,
          deck: a.deck,
          publisher: a.publisher?.name ?? null,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

const ALTERNATE_MARKERS = [
  'tangent', 'earth-2', 'earth-3', 'earth 2', 'earth 3',
  'alternate', 'elseworld', 'amalgam', 'antimatter',
  'crime syndicate', 'red son', 'injustice', 'flashpoint',
  'kingdom come', 'dark multiverse', 'earth-x', 'earth x',
  'ultraverse', 'wildstorm', 'ultimate universe',
];

function scoreCharacterCandidate(character, query) {
  let score = 0;
  const deckLower = (character.deck || '').toLowerCase();
  const nameLower = (character.name || '').toLowerCase();
  const queryLower = query.toLowerCase();

  for (const marker of ALTERNATE_MARKERS) {
    if (deckLower.includes(marker)) { score -= 20; break; }
  }

  const pub = (character.publisher || '').toLowerCase();
  if (pub === 'dc comics' || pub === 'marvel') score += 10;

  if (nameLower === queryLower) score += 15;
  else if (nameLower.startsWith(queryLower)) score += 5;

  for (const marker of ALTERNATE_MARKERS) {
    if (queryLower.includes(marker)) { score += 25; break; }
  }

  return score;
}

export async function searchComicVine(query) {
  const characters = await searchCharacter(query);
  if (characters.length === 0) return null;

  const best = characters
    .map((c) => ({ ...c, _score: scoreCharacterCandidate(c, query) }))
    .sort((a, b) => b._score - a._score)[0];
  const details = await getCharacterDetails(best.id);

  const [volumes, arcs] = await Promise.all([
    getVolumeDetails(details.volumes.map((v) => v.id)),
    getStoryArcDetails(details.storyArcs.map((a) => a.id)),
  ]);

  return {
    character: {
      name: details.name,
      publisher: details.publisher,
      deck: details.deck,
      firstIssue: details.firstIssue,
    },
    volumes,
    storyArcs: arcs,
  };
}

export async function searchVolumes(query, limit = 5) {
  const params = new URLSearchParams({
    query,
    resources: 'volume',
    limit: String(limit),
    field_list: 'id,name,deck,start_year,count_of_issues,publisher',
  });
  const json = await cvFetch(`/search/?${params}`);
  return (json.results || []).map((v) => ({
    id: v.id,
    name: v.name,
    deck: v.deck,
    startYear: v.start_year,
    issueCount: v.count_of_issues,
    publisher: v.publisher?.name ?? null,
  }));
}

export async function searchStoryArcs(query) {
  const params = new URLSearchParams({
    query,
    resources: 'story_arc',
    limit: '5',
    field_list: 'id,name,deck,publisher',
  });
  const json = await cvFetch(`/search/?${params}`);
  return (json.results || []).map((a) => ({
    id: a.id,
    name: a.name,
    deck: a.deck,
    publisher: a.publisher?.name ?? null,
  }));
}

export async function getVolumeIssues(volumeId, limit = 60) {
  const params = new URLSearchParams({
    filter: `volume:${volumeId}`,
    field_list: 'issue_number,name,cover_date',
    sort: 'cover_date:asc',
    limit: String(limit),
  });
  const json = await cvFetch(`/issues/?${params}`);
  return (json.results || []).map((i) => ({
    number: i.issue_number,
    name: i.name,
    coverDate: i.cover_date,
  }));
}

function toVolume(v) {
  return {
    id: v.id,
    name: v.name,
    deck: v.deck,
    startYear: v.start_year,
    issueCount: v.count_of_issues,
    publisher: v.publisher?.name ?? null,
  };
}

// Every volume whose name contains `name`, a page of 100 at a time. complete
// says whether all of them came back: a common name ("Batman") has thousands.
export async function listVolumesByName(name, maxPages = 4) {
  const filterName = name.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').split(',')[0].trim();
  const volumes = [];
  let total = 0;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      filter: `name:${filterName}`,
      field_list: 'id,name,start_year,count_of_issues,publisher',
      limit: '100',
      offset: String(page * 100),
    });
    const json = await cvFetch(`/volumes/?${params}`);
    total = json.number_of_total_results || 0;
    volumes.push(...(json.results || []).map(toVolume));
    // Too many to list in maxPages: say so now rather than fetch pages that can't finish it.
    if (volumes.length >= total || (json.results || []).length === 0 || total > maxPages * 100) break;
  }
  return { volumes, complete: volumes.length >= total };
}

// The year one issue of a volume came out, or null if the volume has no such
// issue. Issue numbers are matched as ComicVine writes them ("1066", "1").
export async function getIssueYear(volumeId, issueNumber) {
  const params = new URLSearchParams({
    filter: `volume:${volumeId},issue_number:${issueNumber}`,
    field_list: 'cover_date,store_date',
    limit: '1',
  });
  const json = await cvFetch(`/issues/?${params}`);
  const issue = json.results?.[0];
  if (!issue) return null;
  return parseInt((issue.store_date || issue.cover_date || '').slice(0, 4), 10) || 0;
}

const TITLE_SIGNALS = [
  'vol', 'vol.', 'volume', '#', 'issue', 'omnibus',
  'trade', 'tpb', 'hardcover', 'deluxe', 'compendium',
];

function looksLikeTitle(query) {
  const q = query.toLowerCase();
  if (TITLE_SIGNALS.some((s) => q.includes(s))) return true;
  if (/\d{4}/.test(q)) return true;
  if (q.includes(':')) return true;
  return false;
}

// asTitle: the caller already knows the query names a series or story arc.
export async function searchComicVineSmartly(query, { asTitle = false } = {}) {
  const titleHint = asTitle || looksLikeTitle(query);

  if (titleHint) {
    const [volumes, arcs, characters] = await Promise.all([
      searchVolumes(query).catch(() => []),
      searchStoryArcs(query).catch(() => []),
      searchCharacter(query).catch(() => []),
    ]);

    const qLower = query.toLowerCase();

    const bestVolume = volumes.find((v) => v.name.toLowerCase().includes(qLower)
      || qLower.includes(v.name.toLowerCase()));
    if (bestVolume) {
      return {
        queryType: 'volume',
        target: bestVolume,
        character: null,
        volumes: [],
        storyArcs: [],
      };
    }

    const bestArc = arcs.find((a) => a.name.toLowerCase().includes(qLower)
      || qLower.includes(a.name.toLowerCase()));
    if (bestArc) {
      return {
        queryType: 'storyArc',
        target: bestArc,
        character: null,
        volumes: [],
        storyArcs: [],
      };
    }

    if (volumes.length > 0) {
      return {
        queryType: 'volume',
        target: volumes[0],
        character: null,
        volumes: [],
        storyArcs: [],
      };
    }

    if (arcs.length > 0) {
      return {
        queryType: 'storyArc',
        target: arcs[0],
        character: null,
        volumes: [],
        storyArcs: [],
      };
    }
  }

  return searchComicVine(query);
}
