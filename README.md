# SoundTube

SoundTube is a browser app for searching YouTube and SoundCloud in one place and building a shared queue. The playback computer runs the official embedded players; guests on the same private network can search, add tracks, skip, and reorder. Listening history, follows, mixes, and recommendations are local to each browser.

## Provider permissions

SoundCloud's standard API terms prohibit a combined SoundCloud/YouTube playback experience. The project owner reports written permission for this app's public source distribution, self-hosting by others, combined playback, and local data storage. The owner also reports written YouTube permission for this app's video-type suggestions and name. Both permissions prohibit **monetization of any kind** and do not establish authorization for a different product or a materially changed fork. The permission letters are not included in this repository. See [provider credentials and permissions](docs/PROVIDERS.md) before enabling either service.

## What you need

- Linux, Node.js 20 or newer, and npm.
- A YouTube Data API v3 key for live YouTube search.
- A SoundCloud Artist Pro subscription to register an app, application credentials, **and appropriate authorization** for the way this app uses SoundCloud.
- A modern browser on the playback computer. Guests use any browser on the same trusted LAN.

Without a YouTube key, YouTube shows labeled sample results for UI evaluation. These samples cannot play because the required pre-play status check needs a key. Without SoundCloud credentials, SoundCloud search shows a setup message instead of unrelated sample tracks.

## Quick start

```sh
npm ci
cp .env.example .env
# Edit .env and add your own provider credentials.
npm run build
npm run start:lan
```

Open `http://127.0.0.1:5173/` on the playback computer. It automatically claims the host role and displays the party code. Guests open `http://HOST_IP:5173/` on the same network. They can enter the code or request access by name; requests appear in the host browser for approval. The host browser must stay open for playback and for join approvals. Do not expose port 5173 to the internet.

For development, `npm run dev` serves the UI on loopback at port 5173 and the API at port 4174. `npm run dev:lan` exposes the development server to the LAN; use the built `start:lan` command for normal use.

See [Linux installation](docs/INSTALL-LINUX.md) for an optional `.local` address, a boot service, and opening the playback browser at login. Read [provider credentials](docs/PROVIDERS.md) and [privacy and data](docs/PRIVACY.md) before sharing access.

For updates, see the [Linux update instructions](docs/INSTALL-LINUX.md#updating). Maintainers should read [publishing a release](docs/RELEASING.md) before tagging a new version.

## Core behavior

- Search selected platforms only when you submit; results are grouped by platform and can be paged.
- The playback PC checks GitHub for published releases when the host opens SoundTube. A host-only notice offers one-click updates; manual and systemd starts use the same launcher. Updates keep the original install folder, credentials, and local server data.
- See an estimate of remaining YouTube search calls and the time until the daily Pacific Time reset. The app counts its own attempts; Google Cloud Console has exact project usage.
- Play eligible items in the official YouTube or SoundCloud embeds. Before opening a YouTube player, the app checks its current embed and Made for Kids status. It skips and hides videos that cannot be played here. A YouTube API key is required for this check.
- Automatic YouTube playback waits until more than half of the host player is visible. If a guest changes the track while the host has scrolled away or switched tabs, the host can return to the player to start it.
- Follow YouTube channels and SoundCloud creators, browse recent uploads, and use local listening history for approximate recommendations.
- Queue items from both platforms, save mixes, and share live queue controls with guests on a private LAN.
- Provider credentials stay in the Node backend; browser code receives search results, not secrets.
- Saved YouTube details are cleared after 29 days. Saved mixes keep video IDs and refresh expired titles and artwork through the YouTube API when started; a provider outage or missing key can delay that refresh.

## Project layout

| Path | Purpose |
| --- | --- |
| `server/index.ts` | HTTP API and provider integrations |
| `server/party.ts` | Party code, sessions, queue, and live events |
| `src/App.tsx` | Browser UI and local features |
| `src/components/Player.tsx` | Official embedded players |
| `src/storage.ts` | Browser storage and short-lived search cache |
| `scripts/setup-local-name.sh` | Configure Avahi to advertise a `.local` name |
| `scripts/install-service.sh` | Build and install the optional systemd server service |
| `scripts/run-lan.sh` | Launch the active version and restart after a host-approved update |
| `scripts/open-host.sh` | Wait for the server and open the host browser at desktop login |

## Security boundaries

The party code is a shared secret. Anyone with it on the trusted LAN can control playback and consume the host's provider API quota. A guest approved by the host gets the same control without seeing the code. SoundTube uses a 16-character random code by default, limits join attempts, requires a party session for provider requests in the built LAN server, and keeps secrets out of Git. It is **not** designed for port forwarding, public hosting, reverse proxies, or untrusted Wi-Fi.

## License

The application source is [MIT licensed](LICENSE). Provider content, [trademarks and logos](docs/BRANDING.md), API credentials, and any provider-specific permission are separate from this software license. MIT permits commercial use of the code, but the reported provider permissions forbid monetization of this integration. You must comply with the applicable [YouTube API policies](https://developers.google.com/youtube/terms/developer-policies) and [SoundCloud API terms](https://developers.soundcloud.com/docs/api/terms-of-use).
