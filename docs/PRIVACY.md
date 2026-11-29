# Privacy and local data

SoundTube is designed for a self-hosted installation on a private network. It has no project-operated analytics or cloud account. The person operating the server is responsible for their installation and for any privacy notice or consent required for their users.

## Data handled by the app

- Search terms and creator IDs are sent from your browser to the host server. The server sends them to the selected provider's API using the host's credentials.
- The host browser and guests exchange the current item, queue items, and device session identifiers through the local server. Party state is saved in `.local-party-state.json` beside the server. The access code is saved there too; session tokens are held in server memory and browser local storage.
- The server stores its count of YouTube search calls for the current Pacific Time day in `.local-youtube-quota.json` beside the server. This file contains counts and dates, not API credentials or search terms.
- When the host opens SoundTube, the server checks the public SoundTube GitHub release page for a newer version. GitHub receives the playback PC's network request. A host-approved update downloads source into `.local-updates/` and builds it there; the original `.env` and local server data remain in the installation folder.
- A guest who requests access sends a name to the host server. Only the host browser sees pending names. Requests expire after two minutes, are removed from server memory shortly afterward, and are not saved to disk.
- Each browser keeps its own search cache, listening history, followed creators, saved mixes, hidden videos, recommendation feedback, and search preferences in local storage. The UI can clear history and manage many of these lists. Clearing site data in browser settings removes all of them for that browser.
- An exported backup contains these browser lists and may include SoundCloud creator names, titles, URLs, and listening history. YouTube titles, artwork, descriptions, and channel names are replaced with ID-only placeholders in exports. Keep backups private and delete old ones yourself.
- Embedded YouTube and SoundCloud players and provider images contact those services directly. Their own privacy policies and cookies may apply, and they may show ads inside their players.

The app does not ask for a YouTube or SoundCloud account password. The provider API keys and SoundCloud secret stay in the host's `.env` file and Node process. Do not share that file.

## Retention and deletion

Search result cache entries expire after five minutes. Listening history entries expire after 30 days, and the UI offers a clear-history action. YouTube video and channel details are scrubbed after 29 days; selected video IDs can remain in mixes and queues, and the app refreshes saved-mix details through YouTube when a mix is started. Other browser data persists until removed in the UI or by clearing the browser's site data. Party state persists on the host until removed or replaced by the host operator. Removing `.local-party-state.json` while the server is stopped resets its stored queue and access code on the next start.

Provider terms can impose stricter retention rules. The project owner reports written SoundCloud permission for local data storage in this app. YouTube's policy requires non-authorized API data to be refreshed or deleted within 30 days; whether saved user-selected video and channel IDs fall under that requirement remains unresolved. Those IDs remain until users remove them or clear browser data.

## Provider policies

Using the app with YouTube involves [YouTube Terms of Service](https://www.youtube.com/t/terms) and [Google Privacy Policy](https://policies.google.com/privacy). The app does not request authorization to a Google account; users can manage other authorized apps in [Google security settings](https://security.google.com/settings/security/permissions). Using SoundCloud involves [SoundCloud Terms of Use](https://soundcloud.com/terms-of-use) and [SoundCloud Privacy Policy](https://soundcloud.com/pages/privacy). Read them before enabling either provider for other people.
