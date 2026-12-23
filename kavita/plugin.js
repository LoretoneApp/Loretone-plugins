// Serves EPUB ebooks from a Kavita library.
// Run:  node kavita/plugin.js
// Then open its /configure page. A config.json beside this file, or KAVITA_URL
// and KAVITA_KEY, sets up the plain link for your own use.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { serve, slug } = require('../soundible-plugin');

const PAGE = 80;
const EPUB = 3;
const BOOK_TYPES = new Set([2, 4]); // Book, Light Novel
const cache = new Map();

/** Your own settings from config.json or the environment, if there are any. */
function ownSettings() {
  const file = path.join(__dirname, 'config.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const url = String(process.env.KAVITA_URL || saved.url || 'http://127.0.0.1:5000').trim();
  const token = String(process.env.KAVITA_KEY || saved.token || '').trim();
  const library = String(process.env.KAVITA_LIBRARY || saved.library || '').trim();
  if (!token || token === 'paste-your-auth-key') return undefined;
  return { url, token, library };
}

async function kavita(config, pathname, { query, headers, timeout, method, body } = {}) {
  const base = `${config.url.replace(/\/+$/, '')}/`;
  const url = new URL(String(pathname).replace(/^\//, ''), base);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The server address must start with http:// or https://');
  if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return fetch(url, {
    method: method || 'GET',
    headers: {
      'x-api-key': config.token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
}

async function getJson(config, pathname, query, extra) {
  const response = await kavita(config, pathname, { query, timeout: 15000, ...extra });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Kavita answered ${response.status} for ${pathname}`);
  return response.json();
}

const configKey = (config) => `${config.url}|${config.token}|${config.library || ''}`;

async function cached(config, name, load) {
  const key = `${configKey(config)}|${name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

const allowedId = (id) => /^[A-Za-z0-9._-]+$/.test(String(id));

function names(people) {
  return (people ?? []).map((person) => person.name || person.Name).filter(Boolean);
}

function isEpubChapter(chapter) {
  const files = chapter.files ?? [];
  if (files.length) return files.every((file) => file.format === EPUB || /\.epub$/i.test(file.filePath || file.extension || ''));
  return true;
}

function bookTitle(series, chapter, count) {
  if (count === 1) return series.name;
  const named = chapter.titleName || chapter.title || chapter.volumeTitle;
  if (named && named !== series.name && !/^chapter\b/i.test(named)) return named;
  if (chapter.volumeTitle && chapter.volumeTitle !== series.name) return `${series.name}: ${chapter.volumeTitle}`;
  return [series.name, chapter.range].filter(Boolean).join(' ');
}

function entryOf(book, link) {
  if (!allowedId(book.id) || !book.title) return null;
  return {
    id: String(book.id),
    title: book.title,
    creators: book.creators,
    ...(book.series ? { series: book.series, seriesNumber: book.seriesNumber } : {}),
    cover: link(`cover/${book.seriesId}/${book.id}`),
  };
}

async function libraries(config) {
  return cached(config, 'libraries', async () => {
    const list = await getJson(config, '/api/Library/libraries') ?? [];
    let found = list.filter((lib) => BOOK_TYPES.has(lib.type));
    if (config.library) found = found.filter((lib) => String(lib.id) === config.library || lib.name === config.library);
    return found;
  });
}

async function seriesIn(config, libraryId) {
  const series = [];
  for (let page = 1; ; page += 1) {
    const response = await kavita(config, '/api/Series/v2', {
      query: { PageNumber: String(page), PageSize: '100' },
      timeout: 15000,
      method: 'POST',
      body: {
        id: 0,
        name: null,
        combination: 0,
        entityType: 0,
        limitTo: 0,
        statements: [{ field: 19, comparison: 0, value: String(libraryId) }],
        sortOptions: { sortField: 1, isAscending: true },
      },
    });
    if (!response.ok) throw new Error(`Kavita answered ${response.status} for /api/Series/v2`);
    const batch = await response.json();
    series.push(...(Array.isArray(batch) ? batch : []));
    const paging = JSON.parse(response.headers.get('pagination') || '{}');
    if (!batch.length || page >= (paging.totalPages || page)) break;
  }
  return series.filter((item) => item.format === EPUB);
}

async function writersOf(config, seriesId, chapter) {
  const fromChapter = names(chapter?.writers);
  if (fromChapter.length) return fromChapter;
  const meta = await getJson(config, '/api/Series/metadata', { seriesId: String(seriesId) });
  return names(meta?.writers);
}

async function booksOf(config) {
  return cached(config, 'ebooks', async () => {
    const books = [];
    for (const library of await libraries(config)) {
      for (const series of await seriesIn(config, library.id)) {
        const volumes = await getJson(config, '/api/Series/volumes', { seriesId: String(series.id) }) ?? [];
        const chapters = volumes.flatMap((volume) => volume.chapters ?? []).filter(isEpubChapter);
        const creators = await writersOf(config, series.id, chapters[0]);
        for (const chapter of chapters) {
          books.push({
            id: chapter.id,
            seriesId: series.id,
            title: bookTitle(series, chapter, chapters.length),
            creators,
            series: chapters.length > 1 ? series.name : undefined,
            seriesNumber: chapters.length > 1 && Number.isFinite(chapter.sortOrder) ? chapter.sortOrder : undefined,
            description: chapter.summary || undefined,
          });
        }
      }
    }
    return books;
  });
}

function sameSharedId(book, id) {
  const title = slug(book.title || '');
  const authors = (book.creators ?? []).map(slug).filter(Boolean);
  if (!title || !authors.length) return false;
  return authors.some((author) => `${title}--${author}` === id) || `${title}--${authors.join('-')}` === id;
}

async function findBook(config, id) {
  const books = await booksOf(config);
  const direct = books.find((book) => String(book.id) === id);
  if (direct) return direct;
  if (!id.includes('--')) return null;
  return books.find((book) => sameSharedId(book, id)) ?? null;
}

function pageOf(catalogId) {
  const page = catalogId === 'all' ? 0 : Number(String(catalogId).replace(/^all\./, ''));
  if (!Number.isInteger(page) || page < 0 || (catalogId !== 'all' && !/^all\.\d+$/.test(catalogId))) return null;
  return page;
}

function paged(items, page) {
  const start = page * PAGE;
  const slice = items.slice(start, start + PAGE);
  return start + PAGE < items.length ? { items: slice, next: `all.${page + 1}.json` } : { items: slice };
}

async function catalog(type, catalogId, { config, link }) {
  if (type !== 'ebook') return null;
  const page = pageOf(catalogId);
  if (page == null) return null;
  return paged((await booksOf(config)).map((book) => entryOf(book, link)).filter(Boolean), page);
}

async function search(type, query, { config, link }) {
  if (type !== 'ebook') return null;
  const words = query.trim().toLowerCase();
  if (words.length < 2) return { items: [] };
  const found = (await booksOf(config)).filter((book) => {
    const hay = `${book.title} ${book.creators.join(' ')} ${book.series || ''}`.toLowerCase();
    return words.split(/\s+/).every((word) => hay.includes(word));
  });
  return { items: found.slice(0, 30).map((book) => entryOf(book, link)).filter(Boolean) };
}

async function meta(type, id, { config, link }) {
  if (type !== 'ebook') return null;
  const book = await findBook(config, id);
  if (!book) return null;
  return {
    ...entryOf(book, link),
    description: book.description,
    parts: [{ id: 'book', title: book.title }],
  };
}

async function stream(type, id, { config, link }) {
  if (type !== 'ebook') return null;
  const book = await findBook(config, id);
  if (!book) return null;
  return {
    options: [{
      id: String(book.id),
      label: 'EPUB from Kavita',
      parts: [{ id: 'book', title: book.title, url: link(`ebook/${book.id}.epub`) }],
    }],
  };
}

function sendUpstream(request, response, upstream) {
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

/** Covers and ebooks come through here, so the app never sees the key. */
async function proxy(config, request, response, pathname, query) {
  const headers = {};
  if (request.headers.range) headers.Range = request.headers.range;
  sendUpstream(request, response, await kavita(config, pathname, { query, headers }));
}

async function routes(request, response, route, { config }) {
  const cover = route.match(/^\/cover\/([0-9]+)\/([0-9]+)$/);
  if (cover) {
    const chapter = await kavita(config, '/api/Image/chapter-cover', { query: { chapterId: cover[2] } });
    if (chapter.ok) sendUpstream(request, response, chapter);
    else await proxy(config, request, response, '/api/Image/series-cover', { seriesId: cover[1] });
    return true;
  }
  const ebook = route.match(/^\/ebook\/([0-9]+)\.epub$/);
  if (ebook) {
    await proxy(config, request, response, '/api/Download/chapter', { chapterId: ebook[1] });
    return true;
  }
  return false;
}

/** Tried before a link is made. */
async function check(config) {
  let libs;
  try {
    libs = await libraries(config);
  } catch (error) {
    throw new Error(`Could not connect. Check the address and auth key. (${error.message})`);
  }
  if (!libs.length) throw new Error('This key has no book library with that name');
}

const plugin = {
  manifest: {
    id: 'kavita.library',
    name: 'Kavita',
    description: 'EPUB ebooks from your Kavita library',
    catalogs: [{ type: 'ebook', id: 'all', name: 'Kavita books' }],
    search: ['ebook'],
  },
  config: [
    { key: 'url', label: 'Server address', type: 'url', required: true, placeholder: 'https://books.example.com' },
    { key: 'token', label: 'Auth key', type: 'password', required: true },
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
if (require.main === module) serve(plugin, Number(process.env.PORT) || 7004);
