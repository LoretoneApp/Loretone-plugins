# Source format, version 1 (draft)

A **source** is a set of JSON files (or API endpoints that return the same JSON) that tells the app what is available and where to play it. A user adds a source by pasting the link to its `manifest.json`.

## Files

| Path | Answers |
|---|---|
| `manifest.json` | What is this source? |
| `catalog/{type}/{catalogId}.json` | What does it have? |
| `meta/{type}/{itemId}.json` | What is this item? |
| `stream/{type}/{itemId}.json` | Where do I play it? |

All paths are relative to the folder that holds `manifest.json`.

Like Stremio add-ons, a source can do just one job:

- A **catalog source** lists titles (`manifest.json`, catalogs, and optionally `meta` without `parts`).
- An **audio source** answers `stream/{type}/{itemId}.json`. Its `catalogs` may be an empty list.

When someone opens a title, the app asks **every** source for it and lets them pick a recording. It asks for the title's id, so sources that share ids need nothing else. The suggested shared id is `title--creator` in lower case with other characters turned into `-`, such as `the-time-machine--h-g-wells`. A source with its own ids is also found if it has a catalog entry with the same title and creator.

There are three types:

- `audiobook`: an item is a book to listen to.
- `album`: an item is a music album.
- `ebook`: an item is a book to read.

An item is made of one or more **parts**: audio files, such as a book split into several MP3s or the tracks of an album. An ebook has a single part, its file: see [Ebooks](#ebooks).

## manifest.json

```json
{
  "formatVersion": 1,
  "id": "com.example.classics",
  "name": "Public Domain Classics",
  "description": "Free audiobooks",
  "icon": "icon.png",
  "catalogs": [
    { "type": "audiobook", "id": "all", "name": "All books" }
  ]
}
```

All fields are required except `description` and `icon`. `icon` is the source's logo: a square PNG, JPEG or WebP (not SVG), about 128 pixels, as an `https` address or a path relative to the manifest. `id` must stay the same for the life of the source, because the app stores listening progress under it.

## catalog/audiobook/all.json

```json
{
  "items": [
    {
      "id": "pride-and-prejudice",
      "title": "Pride and Prejudice",
      "creators": ["Jane Austen"],
      "cover": "../../covers/pride.jpg"
    }
  ],
  "next": "all-2.json"
}
```

`id` and `title` are required. `creators` means authors for books and artists for albums. A book in a series may give `"series"`, its name, and `"seriesNumber"`, where it comes (`2`, or `2.5` for a story in between). `next` points to the following page and is left out on the last one.

Item and part ids may use letters, numbers, `-`, `_` and `.`, and must not change once published.

## meta/audiobook/pride-and-prejudice.json

```json
{
  "id": "pride-and-prejudice",
  "title": "Pride and Prejudice",
  "creators": ["Jane Austen"],
  "narrators": ["Example Narrator"],
  "description": "A novel of manners.",
  "cover": "../../covers/pride.jpg",
  "parts": [
    { "id": "p1", "title": "Part 1", "duration": 3600 },
    { "id": "p2", "title": "Part 2", "duration": 3420 }
  ],
  "chapters": [
    { "title": "Chapter 1", "part": "p1", "start": 0 },
    { "title": "Chapter 2", "part": "p1", "start": 540 }
  ]
}
```

`id`, `title` and `parts` are required. Parts play in the order listed. `duration` and `start` are in seconds. Without `chapters`, the app treats each part as a chapter.

## stream/audiobook/pride-and-prejudice.json

```json
{
  "streams": {
    "p1": [
      { "url": "https://media.example.com/pride/part1.mp3", "label": "128 kbps" }
    ],
    "p2": [
      { "url": "https://media.example.com/pride/part2.mp3", "label": "128 kbps" }
    ]
  }
}
```

Each part id maps to a list of choices. The app uses the first unless the user picks another. `url` is required.

### Configure

A source that takes settings has `"configurable": true` in its manifest and a web page at `configure`, beside the manifest. The page gives the person a new link that carries their settings. The app shows a **Configure** button for it. With `"configurationRequired": true`, the source has nothing until it is configured.

### Search

A source that runs on a server can be searched. Its manifest says for which types, `"search": ["audiobook"]`, and it answers `search/{type}.json?query=words` with the same `items` as a catalog. The app asks as the user types in Search.

### Stream files with several recordings

An audio source should use `options`, which names its own parts, so it needs no `meta` file and each recording can be split differently:

```json
{
  "options": [
    {
      "id": "reader-jane",
      "label": "Read by Jane",
      "parts": [
        { "id": "p1", "title": "Chapter 1", "duration": 1800, "url": "https://media.example.com/1.mp3" }
      ],
      "chapters": [
        { "title": "Chapter 1", "part": "p1", "start": 0, "duration": 540 },
        { "title": "Chapter 2", "part": "p1", "start": 540, "duration": 1260 }
      ]
    }
  ]
}
```

`id`, and each part's `id` and `url`, are required. The `streams` form above is only read for titles in that source's own catalog. An option may list `chapters` the same way a meta file does: `start` is seconds from the start of that part. Without `chapters`, the app treats each part as a chapter.

## Ebooks

An ebook source works like any other, with `ebook` as the type. Its stream file uses `options`, one for each edition, each with **one part** whose `url` is the whole book:

```json
{
  "options": [
    {
      "id": "gutenberg-1342",
      "label": "EPUB from Project Gutenberg",
      "parts": [{ "id": "book", "title": "Pride and Prejudice", "url": "https://example.com/1342.epub" }]
    }
  ]
}
```

The file is an EPUB without copy protection, or plain UTF-8 text, at most 100 MB. To be searched, the manifest says `"search": ["ebook"]`. An ebook and an audiobook of the same book may share an id. The app asks `audience/audiobook/{id}.json` for an ebook's audience when a source does not judge ebooks. [`gutenberg-live`](gutenberg-live/plugin.js) is a whole example.

## Rules

1. **Links** may be full or relative. A relative link is resolved against the file it appears in.
2. **Audio links** must point to the file itself (MP3, M4A, M4B, FLAC), not a web page.
3. **Seeking:** audio hosts must support HTTP range requests.
4. **HTTPS** is required. Plain HTTP works only for `localhost` and `127.0.0.1`, to test a source.
5. **Browser access:** for the web app, JSON, covers and audio should send `Access-Control-Allow-Origin: *`.
6. **Private sources:** put a long random token in the path, such as `https://example.com/<token>/manifest.json`, and use relative links so they keep the token. Anyone who has the link can listen, and full links to audio are only as private as the address they point to.
7. **Unknown fields** are ignored, so later versions can add to the format.
8. **No code:** a source supplies data only. The app never runs anything from it.

## Not in version 1

- **A registry of shared ids.** The convention above is only a suggestion, so spellings can still differ.
- **Sign-in with username and password.**

## Author and artist pages (optional)

A source lists the types it has pages for in its manifest, `"creators":
["audiobook"]`, and answers `creator/{type}/{id}.json`. The id is the name in
lower case with every run of other characters as a hyphen: `h-g-wells`.

```json
{
  "image": "https://example.com/wells.jpg",
  "description": "English writer...",
  "items": [{ "id": "the-time-machine--h-g-wells", "title": "The Time Machine", "creators": ["H. G. Wells"] }]
}
```

All three fields are optional. `items` are entries like a catalog's. Answer 404
for someone unknown.

## Ratings (optional)

A source lists the types it can rate in its manifest, `"ratings":
["audiobook"]`, and answers `rating/{type}/{id}.json`, where the id is
`title--author` as for shared item ids. The app asks for any book, whichever
source it came from.

```json
{ "value": 4.6, "count": 1234, "from": "Example Books" }
```

`value` is out of 5. Answer 404 when there is no rating.

## Audience (optional)

For family limits. A source lists the types it can judge in its manifest,
`"audiences": ["audiobook"]`, and answers `audience/{type}/{id}.json`, where the
id is `title--author`:

```json
{ "audience": "teen" }
```

`audience` is `kids`, `teen` or `adult`. Answer 404 when unsure: a limited
profile is not shown what nobody has judged. Such a source may also put
`"audience"` on the items of its catalogs, searches and author pages, which saves
the app asking one by one.
