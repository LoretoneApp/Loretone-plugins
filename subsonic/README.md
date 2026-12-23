# Subsonic plugin

Serves the albums on a Subsonic or OpenSubsonic music server to Loretone. Navidrome, Gonic, Airsonic and Ampache all speak this API.

1. For Navidrome, open the user menu, then **Players & API keys**, and create a key. For other servers, use the username and password of an account that can stream.
2. Run `node subsonic/plugin.js`.
3. Open `http://127.0.0.1:7005/configure`, fill in the server address and login, and copy your link.
4. In Loretone, open **Settings**, then **Plugins**, choose **Add plugin** and paste it.

Leave the username blank when you paste a Navidrome API key. Fill in the username when you use a password.

Your settings are encrypted inside the link, with a key kept in `.secret`. Anyone who has the link can listen to your library, so keep it private. Deleting `.secret` makes every link stop working.

For your own use you can instead copy `config.example.json` to `config.json` and add `http://127.0.0.1:7005/manifest.json`. That plain link is only offered while the plugin listens on this computer.

The plugin listens on port 7005 so it can run beside the other plugins. Covers and audio are fetched through the plugin, so Loretone never needs the password. Audio is requested with `format=raw`, so seeking uses the original file.

**Hosting it:** set `HOST=0.0.0.0`, `PASSWORD` (asked on the Configure page) and `SECRET`, and put it behind HTTPS. Give the password only to people you trust, because the plugin connects to whatever address they enter.

Environment variables override the file: `SUBSONIC_URL`, `SUBSONIC_USER`, `SUBSONIC_TOKEN`, `SUBSONIC_LIBRARY`, `PORT`.

Only serve music you have the right to share.
