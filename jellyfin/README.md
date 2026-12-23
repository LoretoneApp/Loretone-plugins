# Jellyfin plugin

Serves the audiobooks, albums and EPUB ebooks in your Jellyfin library to Loretone.

1. In Jellyfin, open **Dashboard → API Keys**, create a key, and copy it.
2. Run `node jellyfin/plugin.js`.
3. Open `http://127.0.0.1:7003/configure`, fill in the server address and API key, and copy your link.
4. In Loretone, open **Settings**, then **Plugins**, choose **Add plugin** and paste it.

Your settings are encrypted inside the link, with a key kept in `.secret`. Anyone who has the link can listen to your library, so keep it private. Deleting `.secret` makes every link stop working.

For your own use you can instead copy `config.example.json` to `config.json` and add `http://127.0.0.1:7003/manifest.json`. That plain link is only offered while the plugin listens on this computer.

The plugin listens on port 7003 so it can run beside the other plugins. Covers, audio and ebooks are fetched through the plugin, so Loretone never needs the API key. Audio is requested with `static=true`, so seeking uses the original file.

Jellyfin currently stores each audiobook file as its own item. Files in one folder that share an album name, or that are numbered parts, are shown as one book. A single `.m4b` with chapter marks keeps those chapters.

Only EPUB ebooks are listed. Movies and shows are left out.

**Hosting it:** set `HOST=0.0.0.0`, `PASSWORD` (asked on the Configure page) and `SECRET`, and put it behind HTTPS. Give the password only to people you trust, because the plugin connects to whatever address they enter.

Environment variables override the file: `JF_URL`, `JF_TOKEN`, `JF_LIBRARY`, `PORT`.

Only serve media you have the right to share.
