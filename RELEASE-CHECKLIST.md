# Release checklist

This file records the checks required before making this directory a public GitHub repository.

- [x] Project owner confirmed written SoundCloud permission for public open-source distribution, self-hosting by other people, combined YouTube playback, and local data storage, with no monetization of any kind.
- [x] Project owner confirmed that SoundCloud's grant requires no specific wording or attribution. Do not include the private permission letter in the repository without consent. Treat different products and materially changed forks as outside the confirmed scope.
- [x] Project owner confirmed written YouTube permission for this app's video-type suggestions, covering public distribution and other people self-hosting it, with no monetization. YouTube's policy guide normally disallows inferring a video's category or type. Keep the exception's scope visible in provider documentation; do not include the private letter without consent.
- [x] Project owner confirmed written YouTube permission to use the SoundTube name for this app.
- [x] Review the current provider requirements for this deployment pattern, including player behavior, attribution, privacy notice, and terms links. This review relies on the owner's reported written exceptions and does not resolve the YouTube ID-retention question noted below.
- [x] Replace hand-drawn provider marks with linked, unaltered official YouTube and SoundCloud assets in the content footer. Use plain text and small colored dots elsewhere so the logos are not shrunk below provider guidance. Record their source and separate trademark status in `docs/BRANDING.md`.
- [x] Project owner confirmed that the written SoundCloud permission covers local data storage. Keep that limit and the no-monetization condition visible in release documentation.
- [x] Add 29-day expiry and scrubbing for YouTube metadata in browser and party stores; saved mixes retain identifiers and refresh video details on load.
- [x] Strip YouTube titles, artwork, descriptions, and channel names from exported backups.
- [x] Project owner chose to retain selected YouTube video and channel IDs while the applicability of YouTube's 30-day API-data rule to those IDs remains unclear. This is an accepted unresolved policy risk, not a finding of compliance. Other YouTube API details are scrubbed after 29 days when the app or server runs; exported backups omit them.
- [x] Add a first-run privacy/terms consent screen and an always-visible privacy link.
- [x] Delay automatic YouTube playback until more than half of the host player is visible, as required by YouTube's minimum functionality rules.
- [x] Keep every YouTube thumbnail that starts playback at least 120 by 70 pixels, including queue thumbnails on phones.
- [x] Check each YouTube video's current Made for Kids and embedding status before creating its player. Skip and hide restricted videos; block playback if the check cannot complete.
- [x] Set the owner-confirmed copyright holder name in `LICENSE` to `lolhax888`; provider-owned logo assets are identified separately in `docs/BRANDING.md`.
- [x] Run a clean `npm ci`, `npm run build`, an isolated LAN API test, and a browser preview of the consent and main screens.
- [x] Project owner confirmed host and guest flows on a real private LAN with real provider credentials, including playback transitions, guest queue actions, hostname access on a fresh install, and backup import.
- [x] Scan tracked and intended new public files for credentials, and confirm `.env`, party state, backups, and build output are ignored. Rotate any key that was ever committed or shared publicly.
- [x] Publish source only for the initial repository. Users build locally with `npm ci` and `npm run build`; no prebuilt archive is needed.

The source folder must remain separate from the private installation. Do not copy `.env`, `.local-party-state.json`, local backups, built output, or old zip archives into a public repository.
