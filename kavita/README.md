# Kavita plugin

Serves the EPUB ebooks in your Kavita library to Loretone.

1. In Kavita, open **User Settings → Manage Auth Keys**, create a key, and copy it. The account needs the Download role.
2. Run `node kavita/plugin.js`.
3. Open `http://127.0.0.1:7004/configure`, fill in the server address and auth key, and copy your link.
4. In Loretone, open **Settings**, then **Plugins**, choose **Add plugin** and paste it.

Your settings are encrypted inside the link, with a key kept in `.secret`. Anyone who has the link can read your library, so keep it private. Deleting `.secret` makes every link stop working.

For your own use you can instead copy `config.example.json` to `config.json` and add `http://127.0.0.1:7004/manifest.json`. That plain link is only offered while the plugin listens on this computer.

The plugin listens on port 7004 so it can run beside the other plugins. Covers and ebooks are fetched through the plugin, so Loretone never needs the auth key.

Only Book and Light Novel libraries are listed, and only EPUB files. Comics, manga and PDFs are left out.

**Hosting it:** set `HOST=0.0.0.0`, `PASSWORD` (asked on the Configure page) and `SECRET`, and put it behind HTTPS. Give the password only to people you trust, because the plugin connects to whatever address they enter.

Environment variables override the file: `KAVITA_URL`, `KAVITA_KEY`, `KAVITA_LIBRARY`, `PORT`.

Only serve books you have the right to share.
