// Finds LibriVox recordings on archive.org for whichever book is opened.
// Run:  node librivox-live/plugin.js
const { serve, slug } = require('../soundible-plugin');

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return response.json();
}

const text = (value) => (Array.isArray(value) ? value.join(', ') : String(value ?? ''));
const cleanTitle = (title) => title.replace(/\s*\((version|ver\.?)\s*\d+[^)]*\)/gi, '').trim();

const seconds = (length) =>
  length
    ? Math.round(String(length).split(':').reduce((sum, n) => sum * 60 + (Number(n) || 0), 0))
    : undefined;

/** "mary-shelley" and "mary-w-shelley" are the same person. */
function samePerson(a, b) {
  const x = a.split('-');
  const y = b.split('-');
  return x.every((word) => y.includes(word)) || y.every((word) => x.includes(word));
}

/** One recording as a choice in the app, or null without audio. */
async function option(archive) {
  const data = await getJson(`https://archive.org/metadata/${encodeURIComponent(archive)}`);
  const files = data.files ?? [];
  let audio = files.filter((f) => f.name.endsWith('_64kb.mp3'));
  if (!audio.length) audio = files.filter((f) => f.name.endsWith('.mp3'));
  if (!audio.length) return null;
  audio.sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: archive,
    label: text(data.metadata.title),
    parts: audio.map((file, i) => ({
      id: `p${i + 1}`,
      title: text(file.title) || `Part ${i + 1}`,
      duration: seconds(file.length),
      url: `https://archive.org/download/${archive}/${file.name.split('/').map(encodeURIComponent).join('/')}`,
    })),
  };
}

/** The id is "title--author", which is enough to search for. */
async function stream(type, id) {
  const [title, author] = id.split('--');
  if (type !== 'audiobook' || !author) return null;
  // One-letter pieces come from apostrophes and initials, which search badly,
  // and so does the word before an "s": archive.org keeps "Alice's" as one word.
  const words = (s) => s.split('-').filter((w, i, all) => w.length > 1 && all[i + 1] !== 's');
  if (!words(title).length || !words(author).length) return null;
  const all = (field, list) => list.map((w) => `${field}:"${w}"`).join(' AND ');
  const query = new URLSearchParams({
    q: `collection:librivoxaudio AND ${all('title', words(title))} AND creator:"${words(author).at(-1)}"`,
    'fl[]': 'identifier,title,creator',
    'sort[]': 'downloads desc',
    rows: '30',
    output: 'json',
  });
  // archive.org wants each field as its own fl[].
  query.delete('fl[]');
  for (const field of ['identifier', 'title', 'creator']) query.append('fl[]', field);

  const found = await getJson(`https://archive.org/advancedsearch.php?${query}`);
  const matches = found.response.docs
    .filter((d) => samePerson(slug(text(d.creator)), author))
    // Some titles end ", by Lewis Carroll".
    .filter((d) => {
      const name = cleanTitle(text(d.title));
      return [name, name.replace(/,? by [^,]+$/i, '')].some((t) => slug(t) === title);
    })
    .slice(0, 5);
  const options = (await Promise.all(matches.map((d) => option(d.identifier).catch(() => null))))
    .filter(Boolean);
  return options.length ? { options } : null;
}

/** Books with every typed word in the title or the author's name. */
async function search(type, query) {
  const words = query.toLowerCase().match(/[a-z0-9]{2,}/g);
  if (type !== 'audiobook' || !words) return null;
  const wanted = words.slice(0, 8).map((w) => `(title:${w}* OR creator:${w}*)`);
  const params = new URLSearchParams({
    q: `collection:librivoxaudio AND ${wanted.join(' AND ')}`,
    'sort[]': 'downloads desc',
    rows: '80',
    output: 'json',
  });
  for (const field of ['identifier', 'title', 'creator']) params.append('fl[]', field);
  const found = await getJson(`https://archive.org/advancedsearch.php?${params}`);

  const books = new Map(); // one entry for all the recordings of a book
  for (const d of found.response.docs) {
    const title = cleanTitle(text(d.title));
    const creator = text(d.creator);
    const id = [slug(title), slug(creator)].filter(Boolean).join('--');
    if (!id || id.length > 150 || books.has(id)) continue;
    books.set(id, {
      id,
      title,
      creators: creator ? [creator] : [],
      cover: `https://archive.org/services/img/${d.identifier}`,
    });
  }
  return { items: [...books.values()].slice(0, 30) };
}

const plugin = {
  manifest: {
    id: 'librivox.live',
    name: 'LibriVox live',
    description: 'Search and play all of LibriVox',
    search: ['audiobook'],
  },
  search,
  stream,
};

module.exports = plugin;
if (require.main === module) serve(plugin);
