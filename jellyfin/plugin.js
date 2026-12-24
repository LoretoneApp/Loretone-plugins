// Serves audiobooks, albums and EPUB ebooks from a Jellyfin library.
// Run:  node jellyfin/plugin.js
// Then open its /configure page. A config.json beside this file, or JF_URL and
// JF_TOKEN, sets up the plain link for your own use.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { serve, slug } = require('../loretone-plugin');

const PAGE = 80;
const AUDIO = /\.(mp3|m4a|m4b|flac|ogg|opus)$/i;
const FIELDS = 'Overview,People,Path,ParentId,MediaSources,Chapters';
const AUTH = (token) =>
  `MediaBrowser Client="Loretone", Device="plugin", DeviceId="loretone-jellyfin", Version="1.0.0", Token="${encodeURIComponent(token)}"`;
const cache = new Map(); // config key -> { at, value }
const users = new Map(); // config key -> user id

/** Your own settings from config.json or the environment, if there are any. */
function ownSettings() {
  const file = path.join(__dirname, 'config.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const url = String(process.env.JF_URL || saved.url || 'http://127.0.0.1:8096').trim();
  const token = String(process.env.JF_TOKEN || saved.token || '').trim();
  const library = String(process.env.JF_LIBRARY || saved.library || '').trim();
  if (!token || token === 'paste-your-api-key') return undefined;
  return { url, token, library };
}

async function jellyfin(config, pathname, { query, headers, timeout } = {}) {
  const base = `${config.url.replace(/\/+$/, '')}/`;
  const url = new URL(String(pathname).replace(/^\//, ''), base);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The server address must start with http:// or https://');
  if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return fetch(url, {
    headers: { Authorization: AUTH(config.token), ...headers },
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
}

async function getJson(config, pathname, query) {
  const response = await jellyfin(config, pathname, { query, timeout: 15000 });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jellyfin answered ${response.status} for ${pathname}`);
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

/** API keys have no user of their own, so pick one. User tokens answer /Users/Me. */
async function userId(config) {
  const key = configKey(config);
  if (users.has(key)) return users.get(key);
  let id;
  const me = await jellyfin(config, '/Users/Me', { timeout: 15000 });
  if (me.ok) id = (await me.json()).Id;
  if (!id) {
    const list = await getJson(config, '/Users');
    id = (list ?? []).find((user) => !user.Policy?.IsDisabled)?.Id ?? list?.[0]?.Id;
  }
  users.set(key, id);
  return id;
}

async function userQuery(config, query = {}) {
  const id = await userId(config);
  return id ? { userId: id, ...query } : query;
}

const allowedId = (id) => /^[A-Za-z0-9._-]+$/.test(id);
const ticks = (value) => (value ? Math.round(value / 10_000_000) : undefined);

function peopleOf(item, kind) {
  return (item.People ?? []).filter((person) => person.Type === kind).map((person) => person.Name).filter(Boolean);
}

function names(list) {
  return (list ?? []).map((entry) => (typeof entry === 'string' ? entry : entry?.Name)).filter(Boolean);
}

function authorsOf(item) {
  const authors = peopleOf(item, 'Author');
  if (authors.length) return authors;
  return names(item.AlbumArtists).concat(item.AlbumArtist ? [item.AlbumArtist] : [], item.Artists ?? []).filter(Boolean);
}

function artistsOf(item) {
  const artists = names(item.AlbumArtists).concat(item.AlbumArtist ? [item.AlbumArtist] : []);
  if (artists.length) return [...new Set(artists)];
  const fromItems = names(item.ArtistItems);
  if (fromItems.length) return fromItems;
  return [...new Set(item.Artists ?? [])];
}

function narratorsOf(item) {
  return peopleOf(item, 'Narrator');
}

function seriesOf(item) {
  if (!item.SeriesName) return {};
  const number = parseFloat(item.IndexNumber);
  return { series: item.SeriesName, seriesNumber: Number.isFinite(number) ? number : undefined };
}

function folderName(item) {
  const file = String(item.Path || '').replace(/\\/g, '/');
  const dir = file.slice(0, Math.max(0, file.lastIndexOf('/')));
  return dir.slice(dir.lastIndexOf('/') + 1);
}

function extOf(item, fallback) {
  const ext = path.extname(item.Path || item.Container || '').toLowerCase();
  if (fallback === '.epub') return ext === '.epub' ? '.epub' : '';
  return AUDIO.test(ext) ? ext : '.mp3';
}

function byPlayOrder(a, b) {
  return (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0)
    || (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)
    || String(a.SortName || a.Name || a.Path || '').localeCompare(String(b.SortName || b.Name || b.Path || ''));
}

function coverOf(item, link) {
  const id = item.ImageTags?.Primary ? item.Id : item.AlbumId;
  return id && allowedId(id) ? { cover: link(`cover/${id}`) } : {};
}

function entryOf(item, type, link, extras = {}) {
  if (!item?.Id || !allowedId(item.Id) || !item.Name) return null;
  const creators = type === 'album' ? artistsOf(item) : authorsOf(item);
  return {
    id: extras.id || item.Id,
    title: extras.title || item.Name,
    creators,
    ...(type === 'audiobook' ? seriesOf(item) : {}),
    ...coverOf(item, link),
  };
}

/** Jellyfin still stores each audio file as its own book. Files in one folder
 *  that share an album, or that are numbered parts, are one title here. */
function groupKey(item, libraryIds) {
  if (!item.ParentId || libraryIds.has(item.ParentId)) return item.Id;
  const album = String(item.Album || '').trim();
  if (album) return `${item.ParentId}:${slug(album)}`;
  if (item.IndexNumber != null) return item.ParentId;
  return item.Id;
}

function groupedBooks(items, libraryIds) {
  const groups = new Map();
  for (const item of items) {
    const key = groupKey(item, libraryIds);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()].map((files) => {
    files.sort(byPlayOrder);
    const first = files[0];
    const title = first.Album || (files.length > 1 ? folderName(first) : '') || first.Name;
    return { id: first.Id, title, files, item: first };
  });
}

function partsOf(files, link) {
  return files.map((file, i) => {
    const ext = extOf(file, '.mp3');
    return {
      id: file.Id,
      title: file.Name || `Part ${i + 1}`,
      duration: ticks(file.RunTimeTicks),
      url: link(`audio/${file.Id}${ext}`),
    };
  }).filter((part) => allowedId(part.id));
}

function chaptersOf(item, partId) {
  return (item.Chapters ?? [])
    .filter((chapter) => chapter.Name)
    .map((chapter) => ({
      title: chapter.Name,
      part: partId,
      start: ticks(chapter.StartPositionTicks) ?? 0,
    }));
}

async function libraries(config) {
  return cached(config, 'libraries', async () => {
    let data;
    try {
      data = await getJson(config, '/Library/MediaFolders');
    } catch {
      const id = await userId(config);
      data = id ? await getJson(config, '/UserViews', { userId: id }) : { Items: [] };
    }
    const wanted = new Set(['books', 'music']);
    let found = (data?.Items ?? []).filter((lib) => !lib.CollectionType || wanted.has(lib.CollectionType));
    if (config.library) found = found.filter((lib) => lib.Id === config.library || lib.Name === config.library);
    return found;
  });
}

function libraryIds(libs) {
  return new Set(libs.map((lib) => lib.Id));
}

async function listAll(config, types, extra = {}) {
  const libs = await libraries(config);
  const items = [];
  const parents = config.library ? libs.map((lib) => lib.Id) : [undefined];
  if (config.library && !parents.length) return { items: [], libraries: libs };
  for (const parentId of parents) {
    let start = 0;
    for (;;) {
      const data = await getJson(config, '/Items', await userQuery(config, {
        recursive: 'true',
        includeItemTypes: types,
        startIndex: String(start),
        limit: '200',
        sortBy: 'SortName',
        sortOrder: 'Ascending',
        fields: FIELDS,
        ...(parentId ? { parentId } : {}),
        ...extra,
      }));
      const batch = data?.Items ?? [];
      items.push(...batch);
      start += batch.length;
      if (!batch.length || start >= (data?.TotalRecordCount ?? start)) break;
    }
  }
  return { items, libraries: libs };
}

async function itemById(config, id) {
  if (!allowedId(id) || id.includes('--')) return null;
  return getJson(config, `/Items/${encodeURIComponent(id)}`, await userQuery(config, { fields: FIELDS }));
}

function sameSharedId(title, creators, id) {
  const work = slug(title || '');
  const people = (creators ?? []).map(slug).filter(Boolean);
  if (!work || !people.length) return false;
  return people.some((person) => `${work}--${person}` === id) || `${work}--${people.join('-')}` === id;
}

async function albumTracks(config, albumId) {
  const data = await getJson(config, '/Items', await userQuery(config, {
    parentId: albumId,
    includeItemTypes: 'Audio',
    sortBy: 'ParentIndexNumber,IndexNumber,SortName',
    fields: FIELDS,
  }));
  return (data?.Items ?? []).sort(byPlayOrder);
}

async function booksOf(config) {
  return cached(config, 'audiobooks', async () => {
    const { items, libraries: libs } = await listAll(config, 'AudioBook');
    return groupedBooks(items, libraryIds(libs));
  });
}

async function findAudiobook(config, id) {
  const books = await booksOf(config);
  const direct = books.find((book) => book.id === id || book.files.some((file) => file.Id === id));
  if (direct) return direct;
  if (!id.includes('--')) {
    const item = await itemById(config, id);
    if (item?.Type === 'AudioBook') {
      return books.find((book) => book.files.some((file) => file.Id === item.Id)) ?? {
        id: item.Id, title: item.Name, files: [item], item,
      };
    }
    return null;
  }
  return books.find((book) => sameSharedId(book.title, authorsOf(book.item), id)) ?? null;
}

async function findAlbum(config, id) {
  const item = await itemById(config, id);
  if (item?.Type === 'MusicAlbum') return item;
  if (!id.includes('--')) return null;
  const { items } = await listAll(config, 'MusicAlbum', { searchTerm: id.split('--')[0].replace(/-/g, ' ') });
  return items.find((album) => sameSharedId(album.Name, artistsOf(album), id)) ?? null;
}

function isEpub(item) {
  return item?.Type === 'Book' && extOf(item, '.epub') === '.epub';
}

async function findEbook(config, id) {
  const item = await itemById(config, id);
  if (isEpub(item)) return item;
  if (!id.includes('--')) return null;
  const { items } = await listAll(config, 'Book', { searchTerm: id.split('--')[0].replace(/-/g, ' ') });
  return items.find((book) => isEpub(book) && sameSharedId(book.Name, authorsOf(book), id)) ?? null;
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
  const page = pageOf(catalogId);
  if (page == null) return null;
  if (type === 'audiobook') {
    const books = await booksOf(config);
    return paged(books.map((book) => entryOf(book.item, type, link, { id: book.id, title: book.title })).filter(Boolean), page);
  }
  if (type === 'album') {
    const { items } = await listAll(config, 'MusicAlbum');
    return paged(items.map((item) => entryOf(item, type, link)).filter(Boolean), page);
  }
  if (type === 'ebook') {
    const { items } = await listAll(config, 'Book');
    return paged(items.filter(isEpub).map((item) => entryOf(item, type, link)).filter(Boolean), page);
  }
  return null;
}

async function search(type, query, { config, link }) {
  const words = query.trim();
  if (words.length < 2) return { items: [] };
  if (type === 'audiobook') {
    const books = (await booksOf(config)).filter((book) => {
      const hay = `${book.title} ${authorsOf(book.item).join(' ')}`.toLowerCase();
      return words.toLowerCase().split(/\s+/).every((word) => hay.includes(word));
    });
    return {
      items: books.slice(0, 30).map((book) => entryOf(book.item, type, link, { id: book.id, title: book.title })).filter(Boolean),
    };
  }
  if (type === 'album') {
    const { items } = await listAll(config, 'MusicAlbum', { searchTerm: words });
    return { items: items.slice(0, 30).map((item) => entryOf(item, type, link)).filter(Boolean) };
  }
  if (type === 'ebook') {
    const { items } = await listAll(config, 'Book', { searchTerm: words });
    return { items: items.filter(isEpub).slice(0, 30).map((item) => entryOf(item, type, link)).filter(Boolean) };
  }
  return null;
}

async function meta(type, id, { config, link }) {
  if (type === 'audiobook') {
    const book = await findAudiobook(config, id);
    if (!book) return null;
    const parts = partsOf(book.files, link);
    if (!parts.length) return null;
    const row = entryOf(book.item, type, link, { id: book.id, title: book.title });
    const chapters = book.files.length === 1 ? chaptersOf(book.item, parts[0].id) : [];
    return {
      ...row,
      narrators: narratorsOf(book.item),
      description: book.item.Overview || undefined,
      parts: parts.map(({ url, ...part }) => part),
      ...(chapters.length ? { chapters } : {}),
    };
  }
  if (type === 'album') {
    const album = await findAlbum(config, id);
    if (!album) return null;
    const parts = partsOf(await albumTracks(config, album.Id), link);
    if (!parts.length) return null;
    return {
      ...entryOf(album, type, link),
      description: album.Overview || undefined,
      parts: parts.map(({ url, ...part }) => part),
    };
  }
  if (type === 'ebook') {
    const book = await findEbook(config, id);
    if (!book) return null;
    return {
      ...entryOf(book, type, link),
      description: book.Overview || undefined,
      parts: [{ id: 'book', title: book.Name }],
    };
  }
  return null;
}

async function stream(type, id, { config, link }) {
  if (type === 'audiobook') {
    const book = await findAudiobook(config, id);
    if (!book) return null;
    const parts = partsOf(book.files, link);
    if (!parts.length) return null;
    const narrators = narratorsOf(book.item);
    const chapters = book.files.length === 1 ? chaptersOf(book.item, parts[0].id) : [];
    return {
      options: [{
        id: book.id,
        label: narrators.length ? `Read by ${narrators.join(', ')}` : book.title,
        parts,
        ...(chapters.length ? { chapters } : {}),
      }],
    };
  }
  if (type === 'album') {
    const album = await findAlbum(config, id);
    if (!album) return null;
    const parts = partsOf(await albumTracks(config, album.Id), link);
    if (!parts.length) return null;
    return { options: [{ id: album.Id, label: album.Name, parts }] };
  }
  if (type === 'ebook') {
    const book = await findEbook(config, id);
    if (!book) return null;
    return {
      options: [{
        id: book.Id,
        label: 'EPUB from Jellyfin',
        parts: [{ id: 'book', title: book.Name, url: link(`ebook/${book.Id}.epub`) }],
      }],
    };
  }
  return null;
}

/** Covers, audio and ebooks come through here, so the app never sees the token. */
async function proxy(config, request, response, pathname, query) {
  const headers = {};
  if (request.headers.range) headers.Range = request.headers.range;
  const upstream = await jellyfin(config, pathname, { query, headers });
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
  const cover = route.match(/^\/cover\/([A-Za-z0-9-]+)$/);
  if (cover) {
    await proxy(config, request, response, `/Items/${cover[1]}/Images/Primary`, {
      maxWidth: '400',
      format: 'Jpg',
    });
    return true;
  }
  const audio = route.match(/^\/audio\/([A-Za-z0-9-]+)(?:\.[A-Za-z0-9]+)?$/);
  if (audio) {
    await proxy(config, request, response, `/Audio/${audio[1]}/stream`, { static: 'true' });
    return true;
  }
  const ebook = route.match(/^\/ebook\/([A-Za-z0-9-]+)\.epub$/);
  if (ebook) {
    await proxy(config, request, response, `/Items/${ebook[1]}/Download`);
    return true;
  }
  return false;
}

/** Tried before a link is made. */
async function check(config) {
  let libs;
  try {
    const info = await getJson(config, '/System/Info');
    if (!info) throw new Error('No server info');
    libs = await libraries(config);
  } catch (error) {
    throw new Error(`Could not connect. Check the address and API key. (${error.message})`);
  }
  if (libs.length) return;
  const found = await listAll(config, 'AudioBook,Book,MusicAlbum');
  if (!found.items.length) throw new Error('This key has no book or music library with that name');
}

const plugin = {
  manifest: {
    id: 'jellyfin.library',
    name: 'Jellyfin',
    description: 'Audiobooks, albums and EPUB ebooks from your Jellyfin library',
    catalogs: [
      { type: 'audiobook', id: 'all', name: 'Jellyfin books' },
      { type: 'album', id: 'all', name: 'Jellyfin music' },
      { type: 'ebook', id: 'all', name: 'Jellyfin ebooks' },
    ],
    search: ['audiobook', 'album', 'ebook'],
  },
  config: [
    { key: 'url', label: 'Server address', type: 'url', required: true, placeholder: 'https://media.example.com' },
    { key: 'token', label: 'API key', type: 'password', required: true },
    { key: 'library', label: 'Library name', placeholder: 'All book and music libraries' },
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
if (require.main === module) serve(plugin, Number(process.env.PORT) || 7003);
