# Loretone plugins

Example plugins for [Loretone](https://github.com/LoretoneApp/Loretone-releases), a player for audiobooks, ebooks and music.

A plugin is a small web server that tells Loretone what you have and where to play it. These run on your own computer or server and need [Node.js](https://nodejs.org) 18 or newer. There is nothing else to install.

## The examples

| Plugin | What it brings | Default port |
|---|---|---|
| [`audiobookshelf`](audiobookshelf) | Audiobooks from your Audiobookshelf library | 7001 |
| [`jellyfin`](jellyfin) | Audiobooks, albums and EPUB ebooks from your Jellyfin library | 7003 |
| [`kavita`](kavita) | EPUB ebooks from your Kavita library | 7004 |
| [`subsonic`](subsonic) | Albums from Navidrome or another Subsonic server | 7005 |
| [`librivox-live`](librivox-live/plugin.js) | Public-domain audiobooks from LibriVox | 7000 |
| [`gutenberg-live`](gutenberg-live/plugin.js) | Public-domain ebooks from Project Gutenberg | 7000 |

LibriVox and Gutenberg share a default port. To run both, set `PORT` for one of them.

## Try one

```
git clone https://github.com/LoretoneApp/Loretone-plugins.git
cd Loretone-plugins
node librivox-live/plugin.js
```

Then in Loretone open **Settings**, then **Plugins**, choose **Add plugin** and paste `http://127.0.0.1:7000/manifest.json`.

The library plugins need your server's address and a key. Each folder's README explains where to find them.

## Write your own

[`soundible-plugin.js`](soundible-plugin.js) handles the web part, so you only write what your plugin knows:

```js
const { serve } = require('./soundible-plugin');

serve({
  manifest: { id: 'com.example.mine', name: 'My plugin' },
  async stream(type, id) {
    if (id !== 'the-time-machine--h-g-wells') return null;
    return {
      options: [{
        id: 'mine',
        label: 'My recording',
        parts: [{ id: 'p1', title: 'Chapter 1', url: 'https://example.com/1.mp3' }],
      }],
    };
  },
});
```

[The format](source-format.md) (which calls a plugin a "source") is plain JSON, so you can write one in any language.

## Keep in mind

- A configured link holds your settings. Anyone who has it can use your library.
- Plugins listen only on your own computer unless you set `HOST`. Put a hosted plugin behind HTTPS and set a `PASSWORD`.
- Only serve media you have the right to share.
- These are examples, offered as is under the [MIT license](LICENSE). The services they connect to are not affiliated with Loretone.
