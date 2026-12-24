# Audiobookshelf plugin

Serves the books in your Audiobookshelf library to Loretone.

1. In Audiobookshelf, open **Config → Users**, click your account, and copy the API token.
2. Run `node audiobookshelf/plugin.js`.
3. Open `http://127.0.0.1:7001/configure`, fill in the server address and token, and copy your link.
4. In Loretone, open **Settings**, then **Plugins**, choose **Add plugin** and paste it.

Your settings are encrypted inside the link, with a key kept in `.secret`. Anyone who has the link can listen to your library, so keep it private. Deleting `.secret` makes every link stop working.

For your own use you can instead copy `config.example.json` to `config.json` and add `http://127.0.0.1:7001/manifest.json`. That plain link is only offered while the plugin listens on this computer.

The plugin listens on port 7001 so it can run beside LibriVox live on 7000. Covers and audio are fetched through the plugin, so Loretone never needs the token. A book kept as one file still lists the chapters Audiobookshelf has for it.

**Hosting it:** set `HOST=0.0.0.0`, `PASSWORD` (asked on the Configure page) and `SECRET`, and put it behind HTTPS. Give the password only to people you trust, because the plugin connects to whatever address they enter.

Environment variables override the file: `ABS_URL`, `ABS_TOKEN`, `ABS_LIBRARY`, `PORT`.

Only serve audio you have the right to share.
