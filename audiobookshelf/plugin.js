// Serves books from an Audiobookshelf library.
// Run:  node audiobookshelf/plugin.js
// Then open its /configure page. A config.json beside this file, or ABS_URL and
// ABS_TOKEN, sets up the plain link for your own use.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { serve, slug } = require('../loretone-plugin');

const PAGE = 80;
const AUDIO = /\.(mp3|m4a|m4b|flac|ogg|opus)$/i;

/** Your own settings from config.json or the environment, if there are any. */
function ownSettings() {
  const file = path.join(__dirname, 'config.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const url = String(process.env.ABS_URL || saved.url || 'http://127.0.0.1:13378').trim();
  const token = String(process.env.ABS_TOKEN || saved.token || '').trim();
  const library = String(process.env.ABS_LIBRARY || saved.library || '').trim();
  if (!token || token === 'paste-your-api-token') return undefined;
  return { url, token, library };
}

async function abs(config, pathname, { query, headers, timeout } = {}) {
  const base = `${config.url.replace(/\/+$/, '')}/`;
  const url = new URL(String(pathname).replace(/^\//, ''), base);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The server address must start with http:// or https://');
  if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return fetch(url, {
    headers: { Authorization: `Bearer ${config.token}`, ...headers },
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
}

async function getJson(config, pathname, query) {
  const response = await abs(config, pathname, { query, timeout: 15000 });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Audiobookshelf answered ${response.status} for ${pathname}`);
  return response.json();
}

const allowedId = (id) => /^[A-Za-z0-9._-]+$/.test(id);

function creatorsOf(item) {
  const meta = item.media?.metadata ?? {};
  if (Array.isArray(meta.authors) && meta.authors.length) {
    return meta.authors.map((a) => a.name).filter(Boolean);
  }
  return String(meta.authorName || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

function narratorsOf(item) {
  const meta = item.media?.metadata ?? {};
  if (Array.isArray(meta.narrators) && meta.narrators.length) return meta.narrators.filter(Boolean);
  return String(meta.narratorName || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Full items list their series; short ones say "Name #2, Other #1". */
function seriesOf(item) {
  const meta = item.media?.metadata ?? {};
  const first = [meta.series].flat().filter(Boolean)[0];
  const named = String(meta.seriesName || '').split(', ')[0].match(/^(.*?)(?: #([\d.]+))?$/);
  const name = first?.name ?? named?.[1];
  if (!name) return {};
  const number = parseFloat(first?.sequence ?? named?.[2]);
  return { series: name, seriesNumber: Number.isFinite(number) ? number : undefined };
}

function entry(item, link) {
  if (!item?.id || !allowedId(item.id) || item.mediaType === 'podcast') return null;
  const title = item.media?.metadata?.title;
  if (!title) return null;
  return {
    id: item.id,
    title,
    creators: creatorsOf(item),
    ...seriesOf(item),
    ...(item.media?.coverPath ? { cover: link(`cover/${item.id}`) } : {}),
  };
}

function extOf(file) {
  const ext = String(file.metadata?.ext || path.extname(file.metadata?.filename || '') || '.mp3');
  return AUDIO.test(ext) ? ext.toLowerCase() : '.mp3';
}

/** Audio files of a book, in play order, or an empty list. */
function filesOf(item) {
  const files = (item.media?.audioFiles ?? [])
    .filter((file) => file.ino && !file.exclude && !file.error)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (files.length) return files;
  return (item.media?.tracks ?? [])
    .map((track) => {
      const ino = track.ino || String(track.contentUrl || '').match(/\/file\/([^/?#]+)/)?.[1];
      return ino ? { ...track, ino } : null;
    })
    .filter(Boolean);
}

function partsOf(item, link) {
  return filesOf(item).map((file, i) => {
    const ext = extOf(file);
    const title =
      file.metaTags?.tagTitle ||
      file.title ||
      file.metadata?.filename?.replace(AUDIO, '') ||
      `Part ${i + 1}`;
    return {
      id: `f${file.ino}`.replace(/[^A-Za-z0-9._-]/g, ''),
      title,
      duration: file.duration ? Math.round(file.duration) : undefined,
      url: link(`audio/${item.id}/${file.ino}${ext}`),
    };
  }).filter((part) => allowedId(part.id));
}

/** Audiobookshelf chapter starts are seconds from the start of the book. */
function chaptersOf(item, parts) {
  const files = filesOf(item);
  const raw = item.media?.chapters ?? [];
  if (!raw.length || !parts.length) return [];

  let offset = 0;
  const spans = [];
  for (let i = 0; i < files.length && i < parts.length; i++) {
    const file = files[i];
    const start = typeof file.startOffset === 'number' ? file.startOffset : offset;
    const duration = Number(file.duration) || 0;
    spans.push({ id: parts[i].id, start, end: start + duration, duration });
    offset = start + duration;
  }

  return raw.map((chapter, i) => {
    const at = Number(chapter.start) || 0;
    const until = Number(chapter.end);
    const span =
      spans.find((s) => at + 0.05 >= s.start && (s.duration ? at < s.end : true)) ||
      [...spans].reverse().find((s) => at >= s.start) ||
      spans[0];
    const start = Math.max(0, Math.round(at - span.start));
    const duration = Number.isFinite(until) && until > at ? Math.round(until - at) : undefined;
    return {
      title: String(chapter.title || `Chapter ${i + 1}`),
      part: span.id,
      start,
      ...(duration ? { duration } : {}),
    };
  }).filter((chapter) => chapter.part);
}

async function bookLibraries(config) {
  const data = await getJson(config, '/api/libraries');
  const libraries = (data?.libraries ?? []).filter((lib) => lib.mediaType === 'book');
  if (!config.library) return libraries;
  return libraries.filter((lib) => lib.id === config.library || lib.name === config.library);
}

async function listItems(config, libraryId, page) {
  return getJson(config, `/api/libraries/${encodeURIComponent(libraryId)}/items`, {
    limit: String(PAGE),
    page: String(page),
    sort: 'media.metadata.title',
    minified: '1',
  });
}

async function searchLibrary(config, libraryId, query) {
  const data = await getJson(config, `/api/libraries/${encodeURIComponent(libraryId)}/search`, {
    q: query,
    limit: '24',
  });
  return (data?.book ?? []).map((hit) => hit.libraryItem).filter(Boolean);
}

async function itemById(config, id) {
  if (!allowedId(id) || id.includes('--')) return null;
  return getJson(config, `/api/items/${encodeURIComponent(id)}`, { expanded: '1' });
}

function sameSharedId(item, id) {
  const title = slug(item.media?.metadata?.title || '');
  const authors = creatorsOf(item).map(slug).filter(Boolean);
  if (!title || !authors.length) return false;
  return authors.some((author) => `${title}--${author}` === id) || `${title}--${authors.join('-')}` === id;
}

/** Shared ids look like "title--author". Library ids look like "li_…". */
async function findItem(config, id) {
  const direct = await itemById(config, id);
  if (direct) return direct;
  if (!id.includes('--')) return null;
  const [title] = id.split('--');
  const query = title.replace(/-/g, ' ').trim();
  if (!query) return null;
  for (const library of await bookLibraries(config)) {
    const hits = await searchLibrary(config, library.id, query);
    const match = hits.find((item) => sameSharedId(item, id));
    if (match) return itemById(config, match.id);
  }
  return null;
}

async function catalog(type, catalogId, { config, link }) {
  if (type !== 'audiobook') return null;
  const libraries = await bookLibraries(config);
  if (!libraries.length) return { items: [] };

  // One catalog lists every book library. Pages are "all", then "all.1", "all.2", …
  const page = catalogId === 'all' ? 0 : Number(String(catalogId).replace(/^all\./, ''));
  if (!Number.isInteger(page) || page < 0 || (catalogId !== 'all' && !/^all\.\d+$/.test(catalogId))) {
    return null;
  }

  const items = [];
  let more = false;
  for (const library of libraries) {
    const data = await listItems(config, library.id, page);
    for (const item of data?.results ?? []) {
      const row = entry(item, link);
      if (row) items.push(row);
    }
    if ((data?.results?.length ?? 0) >= PAGE || (page + 1) * PAGE < (data?.total ?? 0)) more = true;
  }
  return more ? { items, next: `all.${page + 1}.json` } : { items };
}

async function search(type, query, { config, link }) {
  if (type !== 'audiobook') return null;
  const words = query.trim();
  if (words.length < 2) return { items: [] };
  const items = [];
  const seen = new Set();
  for (const library of await bookLibraries(config)) {
    for (const item of await searchLibrary(config, library.id, words)) {
      const row = entry(item, link);
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      items.push(row);
    }
  }
  return { items: items.slice(0, 30) };
}

async function meta(type, id, { config, link }) {
  if (type !== 'audiobook') return null;
  const item = await findItem(config, id);
  if (!item) return null;
  const parts = partsOf(item, link);
  if (!parts.length) return null;
  const row = entry(item, link);
  const chapters = chaptersOf(item, parts);
  return {
    ...row,
    narrators: narratorsOf(item),
    description: item.media?.metadata?.description || undefined,
    parts: parts.map(({ url, ...part }) => part),
    ...(chapters.length ? { chapters } : {}),
  };
}

async function stream(type, id, { config, link }) {
  if (type !== 'audiobook') return null;
  const item = await findItem(config, id);
  if (!item) return null;
  const parts = partsOf(item, link);
  if (!parts.length) return null;
  const narrators = narratorsOf(item);
  const chapters = chaptersOf(item, parts);
  return {
    options: [{
      id: item.id,
      label: narrators.length ? `Read by ${narrators.join(', ')}` : item.media.metadata.title,
      parts,
      ...(chapters.length ? { chapters } : {}),
    }],
  };
}

/** Covers and audio come through here, so the app never sees the token. */
async function proxy(config, request, response, pathname) {
  const headers = {};
  if (request.headers.range) headers.Range = request.headers.range;
  const upstream = await abs(config, pathname, { headers });
  const out = {
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
  };
  for (const name of ['content-type', 'content-length', 'content-range', 'etag', 'last-modified', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  response.writeHead(upstream.status, out);
  if (request.method === 'HEAD' || !upstream.body) return response.end();
  Readable.fromWeb(upstream.body).pipe(response);
}

async function routes(request, response, route, { config }) {
  const cover = route.match(/^\/cover\/([A-Za-z0-9_-]+)$/);
  if (cover) {
    await proxy(config, request, response, `/api/items/${cover[1]}/cover?format=jpeg&width=400`);
    return true;
  }
  const audio = route.match(/^\/audio\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9]+)?$/);
  if (audio) {
    await proxy(config, request, response, `/api/items/${audio[1]}/file/${audio[2]}`);
    return true;
  }
  return false;
}

/** Tried before a link is made. */
async function check(config) {
  let libraries;
  try {
    libraries = await bookLibraries(config);
  } catch (error) {
    throw new Error(`Could not connect. Check the address and token. (${error.message})`);
  }
  if (!libraries.length) throw new Error('This token has no book library with that name');
}

const plugin = {
  manifest: {
    id: 'audiobookshelf.library',
    name: 'Audiobookshelf',
    description: 'Books from your Audiobookshelf library',
    catalogs: [{ type: 'audiobook', id: 'all', name: 'Audiobook Shelf' }],
    search: ['audiobook'],
  },
  config: [
    { key: 'url', label: 'Server address', type: 'url', required: true, placeholder: 'https://books.example.com' },
    { key: 'token', label: 'API token', type: 'password', required: true },
    { key: 'library', label: 'Library name', placeholder: 'All book libraries' },
  ],
  defaults: ownSettings(),
  check,
  routes,
  catalog,
  search,
  meta,
  stream,
};

module.exports = plugin;
if (require.main === module) serve(plugin, Number(process.env.PORT) || 7001);
