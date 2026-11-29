# SoundTube

SoundTube is a browser app for searching YouTube and SoundCloud in one place and building a shared queue. The playback computer runs the official embedded players; guests on the same private network can search, add tracks, skip, and reorder. Listening history, follows, mixes, and recommendations are local to each browser.

## Release status

This public-source copy is prepared separately from the original private installation. SoundCloud's standard API terms prohibit a combined SoundCloud/YouTube playback experience. The project owner reports written SoundCloud permission covering public open-source distribution, self-hosting by other people, combined playback with YouTube, and local data storage. The owner also reports written YouTube permission for the app's video-type suggestions with the same public-distribution and self-hosting scope. Both permissions prohibit **monetization of any kind**. They do not establish authorization for a different product or a materially changed fork. The reported permission letters are not included in this repository. See [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md).

The public copy uses its own browser storage keys and its own server state file. It does not automatically import the private installation's queue, follows, or mixes.

## What you need

- Linux, Node.js 20 or newer, and npm.
- A YouTube Data API v3 key for live YouTube search.
- SoundCloud application credentials **and appropriate authorization** for the way this app uses SoundCloud.
- A modern browser on the playback computer. Guests use any browser on the same trusted LAN.

Without provider credentials, that provider shows labeled sample results. These samples are for UI evaluation. YouTube samples cannot play without an API key because the required pre-play status check cannot run.

## Quick start

```sh
npm ci
cp .env.example .env
# Edit .env and add your own provider credentials.
npm run build
npm run start:lan
```

Open `http://127.0.0.1:5173/` on the playback computer. It automatically claims the host role and displays the party code. Guests open `http://HOST_IP:5173/` on the same network and join with that code. The host browser must stay open for playback. Do not expose port 5173 to the internet.

For development, `npm run dev` serves the UI on loopback at port 5173 and the API at port 4174. `npm run dev:lan` exposes the development server to the LAN; use the built `start:lan` command for normal use.

See [Linux installation](docs/INSTALL-LINUX.md) for optional Avahi `.local` naming, a boot service, and host-browser startup; see [provider credentials](docs/PROVIDERS.md) and [privacy and data](docs/PRIVACY.md) before sharing access.

## Core behavior

- Search selected platforms only when you submit; results are grouped by platform and can be paged.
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
| `scripts/open-host.sh` | Wait for the server and open the host browser at desktop login |

## Security boundaries

The party code is a shared secret. Anyone with it on the trusted LAN can control playback and consume the host's provider API quota. The public copy uses a 16-character random code by default, limits join attempts, requires a party session for provider requests in the built LAN server, and keeps secrets out of Git. It is **not** designed for port forwarding, public hosting, reverse proxies, or untrusted Wi-Fi.

## License

The application source is [MIT licensed](LICENSE). Provider content, [trademarks and logos](docs/BRANDING.md), API credentials, and any provider-specific permission are separate from this software license. MIT permits commercial use of the code, but the reported provider permissions forbid monetization of this integration. You must comply with the applicable [YouTube API policies](https://developers.google.com/youtube/terms/developer-policies) and [SoundCloud API terms](https://developers.soundcloud.com/docs/api/terms-of-use).
