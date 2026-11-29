# Provider credentials

Credentials belong to each installation. The repository contains only `.env.example`; copy it to `.env` and keep the real file private. Never put credentials in `src/`, screenshots, issue reports, or commits.

## YouTube

1. In [Google Cloud Console](https://console.cloud.google.com/), create or choose a project.
2. Enable **YouTube Data API v3** for that project.
3. Create an API key under APIs & Services → Credentials.
4. Restrict the key to YouTube Data API v3. The server uses it for public search, channel information, embed eligibility, and a fresh Made for Kids check before playback. Review application restrictions carefully: a backend request may not supply a browser referrer.
5. Set `YOUTUBE_API_KEY=...` in `.env`.

The default YouTube quota is 100 `search.list` calls per day, separate from the daily bucket for other API methods. Loading another search page or searching within a creator's videos uses another search call; refreshing followed channels uses other API methods. The app searches only on submit and caches recent results briefly. Its quota display counts search attempts made through this installation, so the remaining figure is an **estimate**, not an exact balance: other apps using the same Google Cloud project and network failures can make it differ. Google reports exact usage in the [Cloud Console Quotas page](https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas). Daily quotas reset at midnight Pacific Time. If Google assigned your project a different search limit, set `YOUTUBE_SEARCH_DAILY_LIMIT` in `.env`. See [YouTube's quota cost table](https://developers.google.com/youtube/data/determine_quota_cost).

The app does not open a YouTube player when the status check says a video is Made for Kids, unavailable, or blocked from embedding. If the API key is absent or the check fails, playback remains blocked rather than opening an unverified embed.

YouTube's [policy guide](https://developers.google.com/youtube/terms/developer-policies-guide) normally disallows inferring a video's type from API data. The project owner reports a written exception for this app's video-type suggestions covering public distribution and other people self-hosting it, with **no monetization**. That reported permission does not establish authorization for a different product or a materially changed fork.

The owner also reports written permission to use the name **SoundTube** for this app. That does not grant naming rights to forks or other products.

## SoundCloud

1. Read the [SoundCloud API terms](https://developers.soundcloud.com/docs/api/terms-of-use) and [app registration guide](https://developers.soundcloud.com/docs/api/register-app).
2. Get a [SoundCloud Artist Pro subscription](https://developers.soundcloud.com/docs/api/register-app) if you do not already have one. SoundCloud currently requires it to register an API app. Register **your own** application and obtain its client ID and secret. SoundCloud controls API access; this repository does not provide credentials.
3. Make sure your use is authorized, including any written exception needed for combined playback. The project owner's reported permission covers public open-source distribution, **other people self-hosting this app**, combined playback with YouTube, and local data storage, but forbids **all monetization**. This does not establish authorization for a different product or a materially changed fork. Each self-hosted installation still needs SoundCloud to grant its own API credentials.
4. Set `SOUNDCLOUD_CLIENT_ID=...` and `SOUNDCLOUD_CLIENT_SECRET=...` in `.env`.

The backend uses SoundCloud's client credentials flow for public content. No SoundCloud login is required for guests. SoundCloud Go-only content is outside this app's scope.

## Sample mode

Without a YouTube key, YouTube shows clearly labeled sample search results for interface evaluation. These samples cannot play without a key. Without SoundCloud credentials, SoundCloud search shows a setup message. Search results from a provider error or sample mode are not cached by the browser.
