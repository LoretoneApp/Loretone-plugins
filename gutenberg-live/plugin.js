// Search and read Project Gutenberg's free books.
//
//   node gutenberg-live/plugin.js
//
// It searches the catalog file Project Gutenberg publishes for programs,
// fetched once a day, rather than its website.
const { serve, slug } = require('../soundible-plugin');

const CATALOG = 'https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv';
const classics = [1342, 84, 11, 1661, 2701, 98, 345, 174, 1260, 768, 158, 161,
  35, 36, 120, 76, 74, 215, 514, 1400, 46, 55, 43, 5200];

const epub = (number) => `https://www.gutenberg.org/ebooks/${number}.epub3.images`;
const cover = (number) =>
  `https://www.gutenberg.org/cache/epub/${number}/pg${number}.cover.medium.jpg`;

/** Rows of a CSV file, whose quoted fields may hold commas and new lines. */
function* rows(text) {
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[i++];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') (row.push(field), (field = ''));
    else if (c === '\n') {
      yield [...row, field];
      row = [];
      field = '';
    } else if (c !== '\r') field += c;
  }
}

/** "Austen, Jane, 1775-1817" -> "Jane Austen". */
function person(entry) {
  const name = entry
    .replace(/\[[^\]]*\]|\([^)]*\)/g, '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !/\d/.test(x));
  return name.length > 1 ? `${name[1]} ${name[0]}` : name[0];
}

function book(number, title, authors) {
  const short = title.split(/\r?\n|: |; /)[0].trim();
  const author = person(authors.split(';')[0]);
  if (!short || !author) return null;
  const id = `${slug(short)}--${slug(author)}`;
  if (!slug(short) || !slug(author) || id.length > 150) return null;
  return { number, id, title: short, creators: [author] };
}

let kept;
function books() {
  if (kept && Date.now() - kept.at < 86400_000) return kept.books;
  const fetched = (async () => {
    const response = await fetch(CATALOG, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Project Gutenberg answered ${response.status}`);
    const found = [];
    for (const [number, type, , title, language, authors] of rows(await response.text())) {
      if (type !== 'Text' || !language.split('; ').includes('en')) continue;
      const one = book(Number(number), title, authors);
      if (one) found.push(one);
    }
    return found;
  })();
  kept = { at: Date.now(), books: fetched };
  fetched.catch(() => (kept = undefined)); // try again next time
  return fetched;
}

const item = ({ number, id, title, creators }) => ({ id, title, creators, cover: cover(number) });

/** The first of each title: later numbers are mostly further editions. */
function items(found) {
  const seen = new Map();
  for (const one of found) if (!seen.has(one.id)) seen.set(one.id, one);
  return [...seen.values()].map(item);
}

async function catalog(type, id) {
  if (type !== 'ebook' || id !== 'classics') return null;
  const all = new Map((await books()).map((b) => [b.number, b]));
  return { items: items(classics.map((n) => all.get(n)).filter(Boolean)) };
}

/** Books with every typed word in the title or the author's name. */
async function search(type, query) {
  const words = slug(query).split('-').filter(Boolean).slice(0, 8);
  if (type !== 'ebook' || !words.length) return null;
  const found = (await books()).filter((b) => words.every((w) => b.id.includes(w)));
  return { items: items(found).slice(0, 30) };
}

async function stream(type, id) {
  if (type !== 'ebook') return null;
  const found = (await books()).filter((b) => b.id === id).slice(0, 3);
  if (!found.length) return null;
  return {
    options: found.map((b) => ({
      id: `gutenberg-${b.number}`,
      label: `EPUB from Project Gutenberg (no. ${b.number})`,
      parts: [{ id: 'book', title: b.title, url: epub(b.number) }],
    })),
  };
}

const plugin = {
  manifest: {
    id: 'gutenberg.live',
    name: 'Project Gutenberg',
    description: 'Search and read free books',
    catalogs: [{ type: 'ebook', id: 'classics', name: 'Classics to read' }],
    search: ['ebook'],
  },
  catalog,
  search,
  stream,
};

module.exports = plugin;
if (require.main === module) serve(plugin);
