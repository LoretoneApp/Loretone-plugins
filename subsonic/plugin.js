// Serves albums from a Subsonic or OpenSubsonic music server, such as Navidrome.
// Run:  node subsonic/plugin.js
// Then open its /configure page. A config.json beside this file, or SUBSONIC_URL
// and SUBSONIC_TOKEN, sets up the plain link for your own use.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { serve, slug } = require('../soundible-plugin');

const PAGE = 80;
const AUDIO = /\.(mp3|m4a|m4b|flac|ogg|opus)$/i;
const cache = new Map();

/** Your own settings from config.json or the environment, if there are any. */
function ownSettings() {
  const file = path.join(__dirname, 'config.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const url = String(process.env.SUBSONIC_URL || saved.url || 'http://127.0.0.1:4533').trim();
  const username = String(process.env.SUBSONIC_USER || saved.username || '').trim();
  const token = String(process.env.SUBSONIC_TOKEN || saved.token || '').trim();
  const library = String(process.env.SUBSONIC_LIBRARY || saved.library || '').trim();
  if (!token || token === 'paste-your-password-or-api-key') return undefined;
  return { url, username, token, library };
}

function authQuery(config) {
  const query = { v: '1.16.1', c: 'Loretone', f: 'json' };
  if (config.username) {
    const salt = crypto.randomBytes(8).toString('hex');
    query.u = config.username;
    query.s = salt;
    query.t = crypto.createHash('md5').update(config.token + salt).digest('hex');
  } else {
    query.apiKey = config.token;
  }
  return query;
}

async function subsonic(config, endpoint, { query, headers, timeout, json = true } = {}) {
  const base = `${config.url.replace(/\/+$/, '')}/`;
  const url = new URL(`rest/${endpoint}`, base);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The server address must start with http:// or https://');
  const params = { ...authQuery(config), ...query };
  if (!json) delete params.f;
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') url.searchParams.set(key, value);
  }
  return fetch(url, {
    headers,
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
}

async function getJson(config, endpoint, query) {
  const response = await subsonic(config, endpoint, { query, timeout: 15000 });
  if (!response.ok) throw new Error(`The music server answered ${response.status} for ${endpoint}`);
  const data = (await response.json())['subsonic-response'];
  if (!data || data.status !== 'ok') {
    const message = data?.error?.message || `The music server refused ${endpoint}`;
    const error = new Error(message);
    error.code = data?.error?.code;
    throw error;
  }
  return data;
}

const configKey = (config) => `${config.url}|${config.username || ''}|${config.token}|${config.library || ''}`;

async function cached(config, name, load) {
  const key = `${configKey(config)}|${name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

const allowedId = (id) => /^[A-Za-z0-9._-]+$/.test(String(id));

function artistsOf(album) {
  if (album.displayArtist) return [album.displayArtist];
  if (album.artist) return [album.artist];
  return (album.artists ?? []).map((artist) => artist.name).filter(Boolean);
}

function extOf(song) {
  const ext = `.${String(song.suffix || 'mp3').replace(/^\./, '').toLowerCase()}`;
  return AUDIO.test(ext) ? ext : '.mp3';
}

function entryOf(album, link) {
  if (!album?.id || !allowedId(album.id) || !album.name) return null;
  return {
    id: String(album.id),
    title: album.name,
    creators: artistsOf(album),
    ...(album.coverArt && allowedId(album.coverArt) ? { cover: link(`cover/${album.coverArt}`) } : {}),
  };
}

function partsOf(album, link) {
  return (album.song ?? [])
    .filter((song) => song.id && allowedId(song.id))
    .map((song, i) => ({
      id: String(song.id),
      title: song.title || `Track ${i + 1}`,
      duration: song.duration ? Math.round(song.duration) : undefined,
      url: link(`audio/${song.id}${extOf(song)}`),
    }));
}

async function musicFolderId(config) {
  if (!config.library) return undefined;
  return cached(config, 'folder', async () => {
    const data = await getJson(config, 'getMusicFolders');
    const folders = data.musicFolders?.musicFolder ?? [];
    const match = folders.find((folder) => String(folder.id) === config.library || folder.name === config.library);
    if (!match) throw new Error('This account has no music library with that name');
    return String(match.id);
  });
}

async function albumById(config, id) {
  if (!allowedId(id) || id.includes('--')) return null;
  try {
    const data = await getJson(config, 'getAlbum', { id });
    return data.album ?? null;
  } catch (error) {
    if (error.code === 70) return null;
    throw error;
  }
}

function sameSharedId(album, id) {
  const title = slug(album.name || '');
  const artists = artistsOf(album).map(slug).filter(Boolean);
  if (!title || !artists.length) return false;
  return artists.some((artist) => `${title}--${artist}` === id) || `${title}--${artists.join('-')}` === id;
}

async function findAlbum(config, id) {
  const direct = await albumById(config, id);
  if (direct) return direct;
  if (!id.includes('--')) return null;
  const data = await getJson(config, 'search3', {
    query: id.split('--')[0].replace(/-/g, ' '),
    artistCount: '0',
    albumCount: '20',
    songCount: '0',
    musicFolderId: await musicFolderId(config),
  });
  const albums = data.searchResult3?.album ?? [];
  const match = albums.find((album) => sameSharedId(album, id));
  return match ? albumById(config, match.id) : null;
}

function pageOf(catalogId) {
  const page = catalogId === 'all' ? 0 : Number(String(catalogId).replace(/^all\./, ''));
  if (!Number.isInteger(page) || page < 0 || (catalogId !== 'all' && !/^all\.\d+$/.test(catalogId))) return null;
  return page;
}

async function catalog(type, catalogId, { config, link }) {
  if (type !== 'album') return null;
  const page = pageOf(catalogId);
  if (page == null) return null;
  const data = await getJson(config, 'getAlbumList2', {
    type: 'alphabeticalByName',
    size: String(PAGE),
    offset: String(page * PAGE),
    musicFolderId: await musicFolderId(config),
  });
  const albums = data.albumList2?.album ?? [];
  const items = albums.map((album) => entryOf(album, link)).filter(Boolean);
  return albums.length >= PAGE ? { items, next: `all.${page + 1}.json` } : { items };
}

async function search(type, query, { config, link }) {
  if (type !== 'album') return null;
  const words = query.trim();
  if (words.length < 2) return { items: [] };
  const data = await getJson(config, 'search3', {
    query: words,
    artistCount: '0',
    albumCount: '30',
    songCount: '0',
    musicFolderId: await musicFolderId(config),
  });
  return { items: (data.searchResult3?.album ?? []).map((album) => entryOf(album, link)).filter(Boolean) };
}

async function meta(type, id, { config, link }) {
  if (type !== 'album') return null;
  const album = await findAlbum(config, id);
  if (!album) return null;
  const parts = partsOf(album, link);
  if (!parts.length) return null;
  return {
    ...entryOf(album, link),
    parts: parts.map(({ url, ...part }) => part),
  };
}

async function stream(type, id, { config, link }) {
  if (type !== 'album') return null;
  const album = await findAlbum(config, id);
  if (!album) return null;
  const parts = partsOf(album, link);
  if (!parts.length) return null;
  return { options: [{ id: String(album.id), label: album.name, parts }] };
}

/** Covers and audio come through here, so the app never sees the password. */
async function proxy(config, request, response, endpoint, query) {
  const headers = {};
  if (request.headers.range) headers.Range = request.headers.range;
  const upstream = await subsonic(config, endpoint, { query, headers, json: false });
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
  const cover = route.match(/^\/cover\/([A-Za-z0-9._-]+)$/);
  if (cover) {
    await proxy(config, request, response, 'getCoverArt', { id: cover[1], size: '400' });
    return true;
  }
  const audio = route.match(/^\/audio\/([A-Za-z0-9._-]+)(?:\.[A-Za-z0-9]+)?$/);
  if (audio) {
    await proxy(config, request, response, 'stream', { id: audio[1], format: 'raw' });
    return true;
  }
  return false;
}

/** Tried before a link is made. */
async function check(config) {
  try {
    await getJson(config, 'ping');
    if (config.library) await musicFolderId(config);
  } catch (error) {
    throw new Error(`Could not connect. Check the address and login. (${error.message})`);
  }
}

const plugin = {
  manifest: {
    id: 'subsonic.library',
    name: 'Subsonic',
    description: 'Albums from Navidrome or another Subsonic music server',
    catalogs: [{ type: 'album', id: 'all', name: 'Subsonic music' }],
    search: ['album'],
  },
  config: [
    { key: 'url', label: 'Server address', type: 'url', required: true, placeholder: 'https://music.example.com' },
    { key: 'username', label: 'Username', placeholder: 'Leave blank for a Navidrome API key' },
    { key: 'token', label: 'Password or API key', type: 'password', required: true },
    { key: 'library', label: 'Library name', placeholder: 'All music libraries' },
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
if (require.main === module) serve(plugin, Number(process.env.PORT) || 7005);
