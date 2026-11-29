# Security

SoundTube is intended for a trusted private LAN. Do not forward its port to the internet or place it behind a public reverse proxy. The party code grants queue control and provider API access to guests; share it only with people you trust. Approving a join request gives that guest the same access. Request names are self-entered, so approve only requests you expect. Requests expire after two minutes, and the host must approve them in the playback browser.

Keep `.env` private. Use your own provider credentials and restrict the YouTube API key in Google Cloud where possible. If credentials are exposed, rotate them with the provider. The application writes shared party state to `.local-party-state.json` beside the server; protect that file and the working directory from other local users.

Only the host browser on the playback PC can request an in-app update. An update downloads and builds code from a published release of this repository under the account running SoundTube, so review the release details before approving it. Keep the installation folder writable only by the user who runs SoundTube. The updater does not need root access and does not modify `.env`.

To report a security issue, contact the maintainer privately using a contact method on their GitHub profile. If no private contact method is available, open an issue without sensitive details and ask for a private way to share them. Do not post active credentials or exploit details publicly.
