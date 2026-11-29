import 'dotenv/config'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { addPartyListener, cancelJoinRequest, claimPartyHost, getJoinRequestStatus, getPartySession, getPartyState, joinParty, mutateParty, partyAccessCode, requestPartyJoin, resolveJoinRequest, type PartyItem, type PartyMutation } from './party.js'
import { getYouTubeQuotaStatus, markYouTubeSearchAvailable, markYouTubeSearchExhausted, recordYouTubeSearch } from './youtube-quota.js'
import { getUpdateStatus, startUpdate } from './updates.js'

type Provider = 'youtube' | 'soundcloud'
type MediaItem = {
  id: string
  provider: Provider
  title: string
  creator: string
  creatorId?: string
  creatorUrl?: string
  url: string
  thumbnail: string
  durationSec?: number
  description?: string
  publishedAt?: string
  genre?: string
  tags?: string[]
  fetchedAt?: number
}
type ProviderResult = { items: MediaItem[]; mode: 'live' | 'demo'; error?: string; nextPageToken?: string; nextHref?: string }

const port = Number(process.env.PORT ?? 4174)
const host = process.env.HOST ?? '127.0.0.1'
const serveStatic = process.env.APP_SERVE_STATIC === '1'
const distPath = path.resolve(process.env.APP_STATIC_DIR ?? path.resolve(process.cwd(), 'dist'))
const MAX_YOUTUBE_FOLLOWED_CREATORS = 100
const MAX_SOUNDCLOUD_FOLLOWED_CREATORS = 200

function demoItems(query: string): MediaItem[] {
  const safeQuery = query.trim() || 'midnight city'
  return [
    { id: 'jfKfPfyJRdk', provider: 'youtube', title: 'lofi hip hop radio 📚 beats to relax / study to', creator: 'Lofi Girl', url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk', thumbnail: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg', durationSec: 3600, description: `Sample item for “${safeQuery}” — add a YouTube API key for live search.` },
    { id: '5qap5aO4i9A', provider: 'youtube', title: 'lofi hip hop radio — beats to relax / study to', creator: 'ChilledCow archive', url: 'https://www.youtube.com/watch?v=5qap5aO4i9A', thumbnail: 'https://i.ytimg.com/vi/5qap5aO4i9A/hqdefault.jpg', durationSec: 3600, description: `Sample item for “${safeQuery}” — add a YouTube API key for live search.` },
    { id: 'dQw4w9WgXcQ', provider: 'youtube', title: 'Never Gonna Give You Up', creator: 'Rick Astley', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', durationSec: 212, description: `Sample item for “${safeQuery}” — add a YouTube API key for live search.` },
  ]
}

async function searchYouTube(query: string, pageToken?: string, channelId?: string): Promise<ProviderResult> {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) return channelId ? { items: [], mode: 'demo' } : { items: demoItems(query), mode: 'demo' }
  const url = new URL('https://www.googleapis.com/youtube/v3/search')
  const params = new URLSearchParams({ part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '10', key })
  if (query) params.set('q', query)
  if (channelId) params.set('channelId', channelId)
  if (pageToken) params.set('pageToken', pageToken)
  url.search = params.toString()
  await recordYouTubeSearch()
  const response = await fetch(url)
  if (!response.ok) {
    const errorData = await response.json().catch(() => null) as { error?: { message?: string; errors?: Array<{ reason?: string }> } } | null
    const reason = errorData?.error?.errors?.map((entry) => entry.reason).filter(Boolean).join(', ')
    const detail = [reason, errorData?.error?.message].filter(Boolean).join(': ')
    if (/quotaExceeded|dailyLimitExceeded|usageLimits|quota.{0,40}exceed|exceed.{0,40}quota/i.test(detail)) await markYouTubeSearchExhausted()
    throw new Error(`YouTube search returned ${response.status}${detail ? ` — ${detail}` : ''}`)
  }
  await markYouTubeSearchAvailable()
  const data = await response.json() as { items?: Array<{ id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string; description?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } } }> }
  const candidates = data.items ?? []
  const ids = candidates.map((entry) => entry.id?.videoId).filter((id): id is string => Boolean(id))
  if (ids.length === 0) return { items: [], mode: 'live', nextPageToken: (data as typeof data & { nextPageToken?: string }).nextPageToken }

  const statusUrl = new URL('https://www.googleapis.com/youtube/v3/videos')
  statusUrl.search = new URLSearchParams({ part: 'status', id: ids.join(','), key }).toString()
  const statusResponse = await fetch(statusUrl)
  if (!statusResponse.ok) throw new Error(`YouTube video status lookup returned ${statusResponse.status}`)
  const statusData = await statusResponse.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean } }> }
  const embeddableIds = new Set((statusData.items ?? []).filter((video) => video.status?.embeddable === true).map((video) => video.id))

  const items = candidates.flatMap((entry): MediaItem[] => {
    const id = entry.id?.videoId
    if (!id || !embeddableIds.has(id)) return []
    const snippet = entry.snippet ?? {}
    const creatorId = (snippet as typeof snippet & { channelId?: string }).channelId
    return [{ id, provider: 'youtube', title: snippet.title ?? 'Untitled video', creator: snippet.channelTitle ?? 'YouTube creator', creatorId, creatorUrl: creatorId ? `https://www.youtube.com/channel/${creatorId}` : undefined, url: `https://www.youtube.com/watch?v=${id}`, thumbnail: snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.default?.url ?? '', description: snippet.description, fetchedAt: Date.now() }]
  })
  return { items, mode: 'live', nextPageToken: (data as typeof data & { nextPageToken?: string }).nextPageToken }
}

type YouTubeChannel = { id: string; name: string; url: string; thumbnail: string; fetchedAt?: number }
type YouTubeChannelDetails = YouTubeChannel & { uploadsPlaylistId: string }
type SoundCloudCreator = { id: string; name: string; url: string; thumbnail: string }

function parseYouTubeChannelInput(input: string) {
  const value = input.trim()
  if (/^UC[A-Za-z0-9_-]{22}$/.test(value)) return { id: value }
  if (/^@[A-Za-z0-9._-]{3,30}$/.test(value)) return { handle: value }
  let parsed: URL
  try { parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`) }
  catch { throw new Error('Enter a YouTube channel URL, @handle, or channel ID.') }
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(parsed.hostname.toLowerCase())) {
    throw new Error('Use a youtube.com channel URL, @handle, or channel ID.')
  }
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 1 && /^@[A-Za-z0-9._-]{3,30}$/.test(segments[0])) return { handle: segments[0] }
  if (segments.length === 2 && segments[0] === 'channel' && /^UC[A-Za-z0-9_-]{22}$/.test(segments[1])) return { id: segments[1] }
  if (segments.length === 2 && segments[0] === 'user' && /^[A-Za-z0-9._-]{1,100}$/.test(segments[1])) return { username: segments[1] }
  throw new Error('Use a channel link in the /@handle or /channel/ID format. Custom /c/ links are not supported.')
}

async function resolveYouTubeChannel(input: string): Promise<YouTubeChannelDetails> {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) throw new Error('Add a YouTube API key to resolve channels.')
  const query = parseYouTubeChannelInput(input)
  const url = new URL('https://www.googleapis.com/youtube/v3/channels')
  const params = new URLSearchParams({ part: 'snippet,contentDetails', key })
  if (query.id) params.set('id', query.id)
  if (query.handle) params.set('forHandle', query.handle)
  if (query.username) params.set('forUsername', query.username)
  url.search = params.toString()
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`YouTube channel lookup returned ${response.status}.`)
  const data = await response.json() as { items?: Array<{ id?: string; snippet?: { title?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } }; contentDetails?: { relatedPlaylists?: { uploads?: string } } }> }
  const channel = data.items?.[0]
  const id = channel?.id
  const uploadsPlaylistId = channel?.contentDetails?.relatedPlaylists?.uploads
  if (!id || !uploadsPlaylistId) throw new Error('Could not find that YouTube channel. Check the link or handle and try again.')
  return { id, name: channel.snippet?.title ?? 'YouTube channel', url: `https://www.youtube.com/channel/${id}`, thumbnail: channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url ?? '', uploadsPlaylistId, fetchedAt: Date.now() }
}

function parseYouTubeDuration(duration: string | undefined) {
  if (!duration) return undefined
  const parts = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/)
  if (!parts) return undefined
  return Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0)
}

async function resolveYouTubeVideos(ids: string[]): Promise<MediaItem[]> {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) throw new Error('Add a YouTube API key to refresh saved video details.')
  if (!ids.length) return []
  const url = new URL('https://www.googleapis.com/youtube/v3/videos')
  url.search = new URLSearchParams({ part: 'snippet,status,contentDetails', id: ids.join(','), key }).toString()
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`YouTube video refresh returned ${response.status}.`)
  const data = await response.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean }; snippet?: { title?: string; channelTitle?: string; channelId?: string; description?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } }; contentDetails?: { duration?: string } }> }
  return (data.items ?? []).flatMap((video): MediaItem[] => {
    if (!video.id || video.status?.embeddable !== true) return []
    const snippet = video.snippet ?? {}
    return [{ id: video.id, provider: 'youtube', title: snippet.title ?? 'Untitled video', creator: snippet.channelTitle ?? 'YouTube creator', creatorId: snippet.channelId, creatorUrl: snippet.channelId ? `https://www.youtube.com/channel/${snippet.channelId}` : undefined, url: `https://www.youtube.com/watch?v=${video.id}`, thumbnail: snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.default?.url ?? '', description: snippet.description, publishedAt: snippet.publishedAt, durationSec: parseYouTubeDuration(video.contentDetails?.duration), fetchedAt: Date.now() }]
  })
}

async function checkYouTubePlayback(id: string) {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) throw new Error('A YouTube API key is needed to verify this video before playback.')
  const url = new URL('https://www.googleapis.com/youtube/v3/videos')
  url.search = new URLSearchParams({ part: 'id,status', id, key }).toString()
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`YouTube playback check returned ${response.status}.`)
  const data = await response.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean; madeForKids?: boolean } }> }
  const video = data.items?.find((entry) => entry.id === id)
  if (!video) return { playable: false, reason: 'unavailable' }
  if (typeof video.status?.madeForKids !== 'boolean') throw new Error('YouTube did not provide the Made for Kids status; playback was blocked.')
  if (video.status.madeForKids) return { playable: false, reason: 'made-for-kids' }
  if (video.status.embeddable !== true) return { playable: false, reason: 'embedding-restricted' }
  return { playable: true }
}

async function getFollowedChannelUploads(channelIds: string[]) {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) throw new Error('Add a YouTube API key to load channel uploads.')
  if (!channelIds.length) return { items: [], failedChannelIds: [] as string[] }

  const channelsUrl = new URL('https://www.googleapis.com/youtube/v3/channels')
  channelsUrl.search = new URLSearchParams({ part: 'snippet,contentDetails', id: channelIds.join(','), key }).toString()
  const channelsResponse = await fetch(channelsUrl, { signal: AbortSignal.timeout(15_000) })
  if (!channelsResponse.ok) throw new Error(`YouTube channel list returned ${channelsResponse.status}.`)
  const channelsData = await channelsResponse.json() as { items?: Array<{ id?: string; snippet?: { title?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } }; contentDetails?: { relatedPlaylists?: { uploads?: string } } }> }
  const channels = (channelsData.items ?? []).flatMap((channel) => channel.id && channel.contentDetails?.relatedPlaylists?.uploads ? [{ id: channel.id, name: channel.snippet?.title ?? 'YouTube channel', url: `https://www.youtube.com/channel/${channel.id}`, thumbnail: channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url ?? '', uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads }] : [])
  const foundIds = new Set(channels.map((channel) => channel.id))
  const failedChannelIds = channelIds.filter((id) => !foundIds.has(id))
  const playlistEntries: Array<{ channel: YouTubeChannelDetails; videoId: string; title: string; description?: string; thumbnail: string; publishedAt?: string }> = []

  for (let index = 0; index < channels.length; index += 20) {
    const batch = channels.slice(index, index + 20)
    const playlistResults = await Promise.allSettled(batch.map(async (channel) => {
      const playlistUrl = new URL('https://www.googleapis.com/youtube/v3/playlistItems')
      playlistUrl.search = new URLSearchParams({ part: 'snippet,contentDetails', playlistId: channel.uploadsPlaylistId, maxResults: '10', key }).toString()
      const response = await fetch(playlistUrl, { signal: AbortSignal.timeout(15_000) })
      if (!response.ok) throw new Error(`YouTube uploads returned ${response.status}.`)
      const data = await response.json() as { items?: Array<{ snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } }; contentDetails?: { videoId?: string } }> }
      return (data.items ?? []).flatMap((entry) => {
        const videoId = entry.contentDetails?.videoId
        if (!videoId || entry.snippet?.title === 'Deleted video' || entry.snippet?.title === 'Private video') return []
        return [{ channel, videoId, title: entry.snippet?.title ?? 'Untitled video', description: entry.snippet?.description, thumbnail: entry.snippet?.thumbnails?.medium?.url ?? entry.snippet?.thumbnails?.default?.url ?? '', publishedAt: entry.snippet?.publishedAt }]
      })
    }))
    playlistResults.forEach((result, batchIndex) => {
      if (result.status === 'fulfilled') playlistEntries.push(...result.value)
      else failedChannelIds.push(batch[batchIndex].id)
    })
  }

  const videoDetails = new Map<string, { embeddable: boolean; durationSec?: number }>()
  const videoIds = [...new Set(playlistEntries.map((entry) => entry.videoId))]
  for (let index = 0; index < videoIds.length; index += 50) {
    const ids = videoIds.slice(index, index + 50)
    const videosUrl = new URL('https://www.googleapis.com/youtube/v3/videos')
    videosUrl.search = new URLSearchParams({ part: 'status,contentDetails', id: ids.join(','), key }).toString()
    const response = await fetch(videosUrl, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`YouTube video status lookup returned ${response.status}.`)
    const data = await response.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean }; contentDetails?: { duration?: string } }> }
    ;(data.items ?? []).forEach((video) => { if (video.id) videoDetails.set(video.id, { embeddable: video.status?.embeddable === true, durationSec: parseYouTubeDuration(video.contentDetails?.duration) }) })
  }

  const items = playlistEntries.flatMap((entry): MediaItem[] => {
    const details = videoDetails.get(entry.videoId)
    if (!details?.embeddable) return []
    return [{ id: entry.videoId, provider: 'youtube', title: entry.title, creator: entry.channel.name, creatorId: entry.channel.id, creatorUrl: entry.channel.url, url: `https://www.youtube.com/watch?v=${entry.videoId}`, thumbnail: entry.thumbnail, description: entry.description, publishedAt: entry.publishedAt, durationSec: details.durationSec, fetchedAt: Date.now() }]
  }).sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? ''))
  return { items, failedChannelIds: [...new Set(failedChannelIds)] }
}

async function getChannelUploadPage(channelId: string, pageToken?: string) {
  const key = process.env.YOUTUBE_API_KEY
  if (!key) throw new Error('Add a YouTube API key to load channel uploads.')
  if (!/^UC[A-Za-z0-9_-]{22}$/.test(channelId)) throw new Error('Invalid YouTube channel ID.')
  const channel = await resolveYouTubeChannel(channelId)
  const playlistUrl = new URL('https://www.googleapis.com/youtube/v3/playlistItems')
  const params = new URLSearchParams({ part: 'snippet,contentDetails', playlistId: channel.uploadsPlaylistId, maxResults: '10', key })
  if (pageToken) params.set('pageToken', pageToken)
  playlistUrl.search = params.toString()
  const playlistResponse = await fetch(playlistUrl, { signal: AbortSignal.timeout(15_000) })
  if (!playlistResponse.ok) throw new Error(`YouTube channel uploads returned ${playlistResponse.status}.`)
  const playlistData = await playlistResponse.json() as {
    nextPageToken?: string
    items?: Array<{ snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } }; contentDetails?: { videoId?: string } }>
  }
  const entries = (playlistData.items ?? []).flatMap((entry) => {
    const videoId = entry.contentDetails?.videoId
    if (!videoId || entry.snippet?.title === 'Deleted video' || entry.snippet?.title === 'Private video') return []
    return [{ videoId, title: entry.snippet?.title ?? 'Untitled video', description: entry.snippet?.description, thumbnail: entry.snippet?.thumbnails?.medium?.url ?? entry.snippet?.thumbnails?.default?.url ?? '', publishedAt: entry.snippet?.publishedAt }]
  })
  const videoIds = entries.map((entry) => entry.videoId)
  const videoDetails = new Map<string, { embeddable: boolean; durationSec?: number }>()
  if (videoIds.length) {
    const videosUrl = new URL('https://www.googleapis.com/youtube/v3/videos')
    videosUrl.search = new URLSearchParams({ part: 'status,contentDetails', id: videoIds.join(','), key }).toString()
    const videosResponse = await fetch(videosUrl, { signal: AbortSignal.timeout(15_000) })
    if (!videosResponse.ok) throw new Error(`YouTube video status lookup returned ${videosResponse.status}.`)
    const videosData = await videosResponse.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean }; contentDetails?: { duration?: string } }> }
    ;(videosData.items ?? []).forEach((video) => {
      if (video.id) videoDetails.set(video.id, { embeddable: video.status?.embeddable === true, durationSec: parseYouTubeDuration(video.contentDetails?.duration) })
    })
  }
  const items = entries.flatMap((entry): MediaItem[] => {
    const details = videoDetails.get(entry.videoId)
    if (!details?.embeddable) return []
    return [{ id: entry.videoId, provider: 'youtube', title: entry.title, creator: channel.name, creatorId: channel.id, creatorUrl: channel.url, url: `https://www.youtube.com/watch?v=${entry.videoId}`, thumbnail: entry.thumbnail, description: entry.description, publishedAt: entry.publishedAt, durationSec: details.durationSec, fetchedAt: Date.now() }]
  })
  return { channel: { id: channel.id, name: channel.name, url: channel.url, thumbnail: channel.thumbnail }, items, nextPageToken: playlistData.nextPageToken }
}

let soundCloudToken: { value: string; expiresAt: number } | undefined
async function getSoundCloudToken(): Promise<string> {
  const clientId = process.env.SOUNDCLOUD_CLIENT_ID
  const clientSecret = process.env.SOUNDCLOUD_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('SoundCloud API credentials are not configured')
  if (soundCloudToken && soundCloudToken.expiresAt > Date.now() + 60_000) return soundCloudToken.value
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const response = await fetch('https://secure.soundcloud.com/oauth/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
  })
  if (!response.ok) throw new Error(`SoundCloud token request returned ${response.status}`)
  const data = await response.json() as { access_token: string; expires_in?: number }
  soundCloudToken = { value: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 }
  return data.access_token
}

async function searchSoundCloud(query: string, nextHref?: string, userUrn?: string): Promise<ProviderResult> {
  if (!process.env.SOUNDCLOUD_CLIENT_ID || !process.env.SOUNDCLOUD_CLIENT_SECRET) {
    throw new Error('SoundCloud credentials are not loaded by this server. Check its .env file, then restart SoundTube.')
  }
  const token = await getSoundCloudToken()
  const apiBase = 'https://api.soundcloud.com'
  const url = nextHref ? new URL(nextHref) : new URL(userUrn ? `/users/${encodeURIComponent(userUrn)}/tracks` : '/tracks', apiBase)
  const expectedPath = userUrn ? /^\/users\/[^/]+\/tracks$/ : /^\/tracks$/
  if (url.origin !== apiBase || !expectedPath.test(url.pathname)) throw new Error('Invalid SoundCloud pagination link')
  if (!nextHref) url.search = new URLSearchParams({ ...(query ? { q: query } : {}), access: 'playable', limit: '10', linked_partitioning: 'true' }).toString()
  url.searchParams.delete('client_id')
  const response = await fetch(url, { headers: { Authorization: `OAuth ${token}`, Accept: 'application/json; charset=utf-8' } })
  if (!response.ok) throw new Error(`SoundCloud tracks request returned ${response.status}`)
  const trackShape = { urn: undefined as string | undefined, id: undefined as number | undefined, title: undefined as string | undefined, user: undefined as { urn?: string; id?: number; username?: string; permalink_url?: string } | undefined, permalink_url: undefined as string | undefined, artwork_url: undefined as string | undefined, duration: undefined as number | undefined, description: undefined as string | undefined, genre: undefined as string | undefined, tag_list: undefined as string | undefined, created_at: undefined as string | undefined }
  const data = await response.json() as { collection?: Array<typeof trackShape>; next_href?: string } | Array<typeof trackShape>
  const collection = Array.isArray(data) ? data : data.collection ?? []
  const items = collection.flatMap((track): MediaItem[] => {
    const id = String(track.urn ?? track.id ?? '')
    if (!id || !track.permalink_url) return []
    const tags = [...(track.tag_list ?? '').matchAll(/"([^"]+)"|([^\s]+)/g)].map((match) => match[1] ?? match[2]).filter(Boolean).slice(0, 12)
    // SoundCloud's user-tracks endpoint expects the numeric user ID. Keep the
    // public profile URL separately for opening the creator on SoundCloud.
    const creatorId = track.user?.id ? String(track.user.id) : undefined
    return [{ id, provider: 'soundcloud', title: track.title ?? 'Untitled track', creator: track.user?.username ?? 'SoundCloud creator', creatorId, creatorUrl: track.user?.permalink_url, url: track.permalink_url, thumbnail: track.artwork_url ?? '', durationSec: track.duration ? Math.round(track.duration / 1000) : undefined, description: track.description, genre: track.genre, tags, publishedAt: track.created_at }]
  })
  const nextHrefValue = data && !Array.isArray(data) ? data.next_href : undefined
  if (!nextHrefValue) return { items, mode: 'live' }
  const nextUrl = new URL(nextHrefValue)
  if (nextUrl.origin !== apiBase) throw new Error('SoundCloud returned an invalid pagination link')
  nextUrl.searchParams.delete('client_id')
  return { items, mode: 'live', nextHref: nextUrl.toString() }
}

function parseSoundCloudProfileInput(input: string): string {
  const value = input.trim()
  let profileUrl: URL
  try { profileUrl = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`) }
  catch { throw new Error('Enter a public SoundCloud profile URL, such as soundcloud.com/artist.') }
  if (!['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(profileUrl.hostname.toLowerCase())) throw new Error('Use a public soundcloud.com profile URL.')
  const segments = profileUrl.pathname.split('/').filter(Boolean)
  if (segments.length !== 1 || !/^[A-Za-z0-9_-]{1,100}$/.test(segments[0])) throw new Error('Use a creator profile URL such as soundcloud.com/artist, not a track link.')
  profileUrl.search = ''
  profileUrl.hash = ''
  profileUrl.hostname = 'soundcloud.com'
  profileUrl.protocol = 'https:'
  return profileUrl.toString().replace(/\/$/, '')
}

async function resolveSoundCloudCreator(input: string): Promise<SoundCloudCreator> {
  const profileUrl = parseSoundCloudProfileInput(input)
  const token = await getSoundCloudToken()
  const url = new URL('/resolve', 'https://api.soundcloud.com')
  url.searchParams.set('url', profileUrl)
  const response = await fetch(url, { headers: { Authorization: `OAuth ${token}`, Accept: 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`SoundCloud creator lookup returned ${response.status}.`)
  const data = await response.json() as { id?: number; kind?: string; username?: string; permalink_url?: string; avatar_url?: string }
  if (!data.id || data.kind !== 'user') throw new Error('Could not find that SoundCloud creator. Check the profile URL and try again.')
  return { id: String(data.id), name: data.username ?? 'SoundCloud creator', url: data.permalink_url ?? profileUrl, thumbnail: data.avatar_url ?? '' }
}

async function resolveSoundCloudFollowingList(input: string): Promise<SoundCloudCreator> {
  const value = input.trim()
  let parsed: URL
  try { parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`) }
  catch { throw new Error('Enter a public SoundCloud profile or following-list URL.') }
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 2 && segments[1].toLowerCase() === 'following') parsed.pathname = `/${segments[0]}`
  return resolveSoundCloudCreator(parsed.toString())
}

async function getSoundCloudFollowings(creatorId: string, nextHref?: string) {
  if (!/^\d{1,20}$/.test(creatorId)) throw new Error('Invalid SoundCloud creator ID.')
  const token = await getSoundCloudToken()
  const apiBase = 'https://api.soundcloud.com'
  const url = nextHref ? new URL(nextHref) : new URL(`/users/${encodeURIComponent(creatorId)}/followings`, apiBase)
  if (url.origin !== apiBase || url.pathname !== `/users/${creatorId}/followings`) throw new Error('Invalid SoundCloud following-list pagination link.')
  if (!nextHref) url.search = new URLSearchParams({ limit: '50', linked_partitioning: 'true' }).toString()
  url.searchParams.delete('client_id')
  const response = await fetch(url, { headers: { Authorization: `OAuth ${token}`, Accept: 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`SoundCloud following list returned ${response.status}.`)
  const data = await response.json() as { collection?: Array<{ id?: number; urn?: string; kind?: string; username?: string; permalink_url?: string; avatar_url?: string }>; next_href?: string } | Array<{ id?: number; urn?: string; kind?: string; username?: string; permalink_url?: string; avatar_url?: string }>
  const collection = Array.isArray(data) ? data : data.collection ?? []
  const creators = collection.flatMap((user): SoundCloudCreator[] => {
    if (user.kind && user.kind !== 'user') return []
    const id = String(user.id ?? user.urn?.split(':').at(-1) ?? '')
    if (!/^\d{1,20}$/.test(id)) return []
    return [{ id, name: user.username ?? 'SoundCloud creator', url: user.permalink_url ?? `https://soundcloud.com`, thumbnail: user.avatar_url ?? '' }]
  })
  const nextHrefValue = !Array.isArray(data) ? data.next_href : undefined
  if (!nextHrefValue) return { creators }
  const nextUrl = new URL(nextHrefValue)
  if (nextUrl.origin !== apiBase || nextUrl.pathname !== `/users/${creatorId}/followings`) throw new Error('SoundCloud returned an invalid following-list pagination link.')
  nextUrl.searchParams.delete('client_id')
  return { creators, nextHref: nextUrl.toString() }
}

async function getFollowedSoundCloudUploads(creatorIds: string[]) {
  if (!creatorIds.length) return { items: [] as MediaItem[], failedCreatorIds: [] as string[] }
  const items: MediaItem[] = []
  const failedCreatorIds: string[] = []
  for (let index = 0; index < creatorIds.length; index += 20) {
    const batch = creatorIds.slice(index, index + 20)
    const settled = await Promise.allSettled(batch.map((creatorId) => searchSoundCloud('', undefined, creatorId)))
    settled.forEach((result, batchIndex) => {
      if (result.status === 'fulfilled') items.push(...result.value.items.slice(0, 10))
      else failedCreatorIds.push(batch[batchIndex])
    })
  }
  items.sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? ''))
  return { items, failedCreatorIds }
}

const sendJson = (res: import('node:http').ServerResponse, status: number, payload: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: import('node:http').IncomingMessage, maxBytes = 8192): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw new Error('Request body is too large.')
    chunks.push(buffer)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }
  catch { throw new Error('Request body must be valid JSON.') }
}

function isPartyItem(value: unknown): value is PartyItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<PartyItem>
  let itemUrl: URL
  let thumbnailUrl: URL | undefined
  try { itemUrl = new URL(item.url ?? ''); thumbnailUrl = item.thumbnail ? new URL(item.thumbnail) : undefined }
  catch { return false }
  const validItemHost = item.provider === 'youtube'
    ? ['youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com'].includes(itemUrl.hostname)
    : ['soundcloud.com', 'www.soundcloud.com'].includes(itemUrl.hostname)
  return typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 160
    && (item.provider === 'youtube' || item.provider === 'soundcloud')
    && typeof item.title === 'string' && item.title.length > 0 && item.title.length <= 1000
    && typeof item.creator === 'string' && item.creator.length > 0 && item.creator.length <= 500
    && itemUrl.protocol === 'https:' && validItemHost && item.url!.length <= 2048
    && typeof item.thumbnail === 'string' && item.thumbnail.length <= 2048
    && (!thumbnailUrl || thumbnailUrl.protocol === 'https:')
    && (item.creatorId === undefined || typeof item.creatorId === 'string' && item.creatorId.length <= 160)
    && (item.creatorUrl === undefined || typeof item.creatorUrl === 'string' && item.creatorUrl.length <= 2048 && (() => { try { return new URL(item.creatorUrl).protocol === 'https:' } catch { return false } })())
    && (item.description === undefined || typeof item.description === 'string' && item.description.length <= 20_000)
    && (item.genre === undefined || typeof item.genre === 'string' && item.genre.length <= 200)
    && (item.tags === undefined || Array.isArray(item.tags) && item.tags.length <= 40 && item.tags.every((tag) => typeof tag === 'string' && tag.length <= 100))
    && (item.fetchedAt === undefined || typeof item.fetchedAt === 'number' && Number.isFinite(item.fetchedAt) && item.fetchedAt <= Date.now())
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>()
function withinRateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now()
  const bucket = rateBuckets.get(key)
  if (!bucket || now >= bucket.resetAt) { rateBuckets.set(key, { count: 1, resetAt: now + windowMs }); return true }
  bucket.count += 1
  return bucket.count <= limit
}
setInterval(() => {
  const now = Date.now()
  for (const [key, bucket] of rateBuckets) if (now >= bucket.resetAt) rateBuckets.delete(key)
}, 5 * 60_000).unref()

function isValidPartyMutation(value: unknown): value is PartyMutation {
  if (!value || typeof value !== 'object') return false
  const mutation = value as Partial<PartyMutation> & Record<string, unknown>
  if (mutation.action === 'stop' || mutation.action === 'skip' || mutation.action === 'clear') return true
  if (mutation.action === 'hydrate' || mutation.action === 'replace') return (mutation.current === null || isPartyItem(mutation.current)) && Array.isArray(mutation.queue) && mutation.queue.length <= 500 && mutation.queue.every(isPartyItem)
  if (mutation.action === 'play' || mutation.action === 'add' || mutation.action === 'play-next') return isPartyItem(mutation.item)
  if (mutation.action === 'remove') return typeof mutation.key === 'string' && mutation.key.length <= 200
  if (mutation.action === 'reorder') return typeof mutation.sourceKey === 'string' && typeof mutation.targetKey === 'string' && (mutation.position === 'before' || mutation.position === 'after')
  return false
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
  const publicLan = serveStatic && host === '0.0.0.0'
  if (publicLan && req.method === 'POST' && req.headers.origin) {
    let origin: URL
    try { origin = new URL(req.headers.origin) }
    catch { return sendJson(res, 403, { error: 'Invalid request origin.' }) }
    if (origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)) return sendJson(res, 403, { error: 'Requests must come from this app.' })
  }
  if (publicLan && req.method === 'POST' && url.pathname === '/api/party/join'
      && !withinRateLimit(`join:${req.socket.remoteAddress}`, 10, 5 * 60_000)) {
    return sendJson(res, 429, { error: 'Too many join attempts. Try again in five minutes.' })
  }
  if (host === '0.0.0.0' && req.method === 'POST' && url.pathname === '/api/party/request'
      && !withinRateLimit(`join-request:${req.socket.remoteAddress}`, 5, 5 * 60_000)) {
    return sendJson(res, 429, { error: 'Too many join requests. Try again in five minutes.' })
  }
  if (host === '0.0.0.0' && req.method === 'POST' && url.pathname === '/api/party/request/status'
      && !withinRateLimit(`join-status:${req.socket.remoteAddress}`, 60, 60_000)) {
    return sendJson(res, 429, { error: 'Too many status checks. Try again shortly.' })
  }
  if (publicLan && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/party/') && url.pathname !== '/api/health') {
    const session = getPartySession(req.headers['x-party-token'] as string | undefined)
    if (!session) return sendJson(res, 401, { error: 'Join the party before using provider search.' })
    if (!withinRateLimit(`provider:${req.socket.remoteAddress}`, 120, 60_000)) return sendJson(res, 429, { error: 'Too many requests. Try again in a minute.' })
  }
  if (req.method === 'POST' && url.pathname === '/api/party/host') {
    const isLoopback = (address: string | undefined) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
    const clientAddress = req.headers['x-party-client-address']
    const serverAddress = req.headers['x-party-server-address']
    // Vite's proxy passes the browser address only when the proxy itself is local.
    // Direct production requests use the socket addresses instead.
    const directSameMachine = Boolean(req.socket.remoteAddress && req.socket.localAddress
      && (isLoopback(req.socket.remoteAddress) || req.socket.remoteAddress === req.socket.localAddress))
    const proxySameMachine = isLoopback(req.socket.remoteAddress)
      && typeof clientAddress === 'string' && typeof serverAddress === 'string'
      && clientAddress !== '' && (isLoopback(clientAddress) || clientAddress === serverAddress)
    const sameMachine = isLoopback(req.socket.remoteAddress) && typeof clientAddress === 'string'
      ? proxySameMachine : directSameMachine
    if (host !== '0.0.0.0') return sendJson(res, 404, { error: 'LAN party mode is not running.' })
    if (!sameMachine) {
      return sendJson(res, 403, { error: 'Only the playback PC can claim the host role.' })
    }
    try {
      const body = await readJsonBody(req) as { clientId?: unknown }
      if (typeof body.clientId !== 'string') return sendJson(res, 400, { error: 'Invalid device ID.' })
      return sendJson(res, 200, await claimPartyHost(body.clientId))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not join as host.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/party/join') {
    try {
      const body = await readJsonBody(req) as { code?: unknown; clientId?: unknown }
      if (typeof body.code !== 'string' || typeof body.clientId !== 'string') return sendJson(res, 400, { error: 'Enter the party code to join.' })
      return sendJson(res, 200, await joinParty(body.code, body.clientId))
    } catch (error) {
      return sendJson(res, 401, { error: error instanceof Error ? error.message : 'Could not join the party.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/party/request') {
    if (host !== '0.0.0.0') return sendJson(res, 404, { error: 'LAN party mode is not running.' })
    try {
      const body = await readJsonBody(req) as { clientId?: unknown; name?: unknown }
      if (typeof body.clientId !== 'string' || typeof body.name !== 'string') return sendJson(res, 400, { error: 'Enter your name to request access.' })
      return sendJson(res, 200, await requestPartyJoin(body.clientId, body.name))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not request access.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/party/request/status') {
    try {
      const body = await readJsonBody(req) as { requestToken?: unknown }
      if (typeof body.requestToken !== 'string' || !/^[a-f0-9]{48}$/.test(body.requestToken)) return sendJson(res, 400, { error: 'Invalid join request.' })
      return sendJson(res, 200, getJoinRequestStatus(body.requestToken))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not check join request.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/party/request/resolve') {
    const session = getPartySession(req.headers['x-party-token'] as string | undefined)
    if (!session || session.role !== 'host') return sendJson(res, 401, { error: 'Only the host can decide join requests.' })
    try {
      const body = await readJsonBody(req) as { id?: unknown; approve?: unknown }
      if (typeof body.id !== 'string' || typeof body.approve !== 'boolean') return sendJson(res, 400, { error: 'Invalid join decision.' })
      return sendJson(res, 200, resolveJoinRequest(session, body.id, body.approve))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not decide join request.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/party/request/cancel') {
    try {
      const body = await readJsonBody(req) as { requestToken?: unknown }
      if (typeof body.requestToken !== 'string' || !/^[a-f0-9]{48}$/.test(body.requestToken)) return sendJson(res, 400, { error: 'Invalid join request.' })
      return sendJson(res, 200, cancelJoinRequest(body.requestToken))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not cancel join request.' })
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/party/resume') {
    const session = getPartySession(req.headers['x-party-token'] as string | undefined)
    if (!session || session.role !== 'guest') return sendJson(res, 401, { error: 'Your party session has expired.' })
    return sendJson(res, 200, { token: req.headers['x-party-token'], role: 'guest', state: await getPartyState() })
  }
  if (req.method === 'GET' && url.pathname === '/api/party/state') {
    if (!getPartySession(req.headers['x-party-token'] as string | undefined)) return sendJson(res, 401, { error: 'Join the party to view its queue.' })
    return sendJson(res, 200, await getPartyState())
  }
  if (req.method === 'GET' && url.pathname === '/api/party/events') {
    const token = url.searchParams.get('token') ?? undefined
    const session = getPartySession(token)
    if (!session) return sendJson(res, 401, { error: 'Join the party to receive queue updates.' })
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    const unsubscribe = addPartyListener(session.role, (state) => res.write(`data: ${JSON.stringify(state)}\n\n`))
    const heartbeat = setInterval(() => {
      if (!getPartySession(token)) { res.end(); return }
      res.write(': keep-alive\n\n')
    }, 20_000)
    res.on('close', () => { clearInterval(heartbeat); unsubscribe() })
    return
  }
  if (req.method === 'POST' && url.pathname === '/api/party/mutate') {
    const session = getPartySession(req.headers['x-party-token'] as string | undefined)
    if (!session) return sendJson(res, 401, { error: 'Join the party before changing its queue.' })
    try {
      const mutation = await readJsonBody(req, 2_000_000) as PartyMutation
      if (!isValidPartyMutation(mutation)) return sendJson(res, 400, { error: 'Invalid party queue action.' })
      return sendJson(res, 200, await mutateParty(session, mutation))
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not update the party queue.' })
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, providers: { youtube: Boolean(process.env.YOUTUBE_API_KEY), soundcloud: Boolean(process.env.SOUNDCLOUD_CLIENT_ID && process.env.SOUNDCLOUD_CLIENT_SECRET) } })
  }
  if (url.pathname === '/api/update/status' || url.pathname === '/api/update/install') {
    const session = getPartySession(req.headers['x-party-token'] as string | undefined)
    const address = req.socket.remoteAddress
    const sameMachine = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address === req.socket.localAddress
    if (!session || session.role !== 'host' || !sameMachine) return sendJson(res, 403, { error: 'Only the playback PC host can manage updates.' })
    if (req.method === 'GET' && url.pathname === '/api/update/status') {
      return sendJson(res, 200, await getUpdateStatus(url.searchParams.get('refresh') === '1'))
    }
    if (req.method === 'POST' && url.pathname === '/api/update/install') {
      try { return sendJson(res, 202, await startUpdate()) }
      catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not start the update.' }) }
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/youtube/quota') {
    return sendJson(res, 200, await getYouTubeQuotaStatus())
  }
  if (req.method === 'GET' && url.pathname === '/api/youtube/playback-check') {
    const id = url.searchParams.get('id') ?? ''
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return sendJson(res, 400, { error: 'Provide a valid YouTube video ID.' })
    try { return sendJson(res, 200, await checkYouTubePlayback(id)) }
    catch (error) { return sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not verify YouTube playback.' }) }
  }
  if (req.method === 'GET' && url.pathname === '/api/search') {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 160)
    if (query.length < 2) return sendJson(res, 400, { error: 'Enter at least two characters.' })
    const providerParam = url.searchParams.get('providers')
    const selectedProviders = providerParam === null ? ['youtube', 'soundcloud'] as Provider[] : [...new Set(providerParam.split(',').filter((provider): provider is Provider => provider === 'youtube' || provider === 'soundcloud'))]
    if (!selectedProviders.length || (providerParam && providerParam.split(',').some((provider) => provider !== 'youtube' && provider !== 'soundcloud'))) return sendJson(res, 400, { error: 'Select YouTube, SoundCloud, or both.' })
    const settled = await Promise.allSettled(selectedProviders.map((provider) => provider === 'youtube' ? searchYouTube(query) : searchSoundCloud(query)))
    const providers: Record<Provider, ProviderResult | { items: []; mode: 'error'; error: string }> = { youtube: { items: [], mode: 'live' }, soundcloud: { items: [], mode: 'live' } }
    selectedProviders.forEach((provider, index) => {
      const result = settled[index]
      providers[provider] = result.status === 'fulfilled' ? result.value : { items: [], mode: 'error', error: result.reason instanceof Error ? result.reason.message : 'Provider request failed' }
    })
    return sendJson(res, 200, { query, providers, searchedProviders: selectedProviders })
  }
  if (req.method === 'POST' && url.pathname === '/api/youtube/videos/resolve') {
    try {
      const body = await readJsonBody(req) as { ids?: unknown }
      if (!Array.isArray(body.ids) || body.ids.length > 50 || body.ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(id))) return sendJson(res, 400, { error: 'Provide up to 50 valid YouTube video IDs.' })
      return sendJson(res, 200, { items: await resolveYouTubeVideos([...new Set(body.ids as string[])]) })
    } catch (error) {
      return sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not refresh video details.' })
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/search/next') {
    const provider = url.searchParams.get('provider')
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 160)
    if (provider !== 'youtube' && provider !== 'soundcloud') return sendJson(res, 400, { error: 'Choose YouTube or SoundCloud.' })
    if (query.length < 2) return sendJson(res, 400, { error: 'Enter at least two characters.' })
    const pageToken = url.searchParams.get('pageToken') ?? undefined
    const nextHref = url.searchParams.get('nextHref') ?? undefined
    if (provider === 'youtube' && (!pageToken || pageToken.length > 2048)) return sendJson(res, 400, { error: 'Invalid YouTube page token.' })
    if (provider === 'soundcloud' && (!nextHref || nextHref.length > 4096)) return sendJson(res, 400, { error: 'Invalid SoundCloud page link.' })
    try {
      const result = provider === 'youtube' ? await searchYouTube(query, pageToken) : await searchSoundCloud(query, nextHref)
      return sendJson(res, 200, { provider, result })
    } catch (error) {
      return sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not load the next page.' })
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/creator-tracks') {
    const provider = url.searchParams.get('provider')
    const creatorId = url.searchParams.get('creatorId') ?? ''
    if (provider !== 'youtube' && provider !== 'soundcloud') return sendJson(res, 400, { error: 'Choose YouTube or SoundCloud.' })
    if (provider === 'soundcloud' && !/^\d{1,20}$/.test(creatorId)) return sendJson(res, 400, { error: 'Invalid SoundCloud creator ID.' })
    if (!/^[A-Za-z0-9:_-]{3,128}$/.test(creatorId)) return sendJson(res, 400, { error: 'Invalid creator ID.' })
    const pageToken = url.searchParams.get('pageToken') ?? undefined
    const nextHref = url.searchParams.get('nextHref') ?? undefined
    if (pageToken && pageToken.length > 2048) return sendJson(res, 400, { error: 'Invalid YouTube page token.' })
    if (nextHref && nextHref.length > 4096) return sendJson(res, 400, { error: 'Invalid SoundCloud page link.' })
    try {
      const result = provider === 'youtube'
        ? await searchYouTube('', pageToken, creatorId)
        : await searchSoundCloud('', nextHref, creatorId)
      return sendJson(res, 200, { provider, result })
    } catch (error) {
      return sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not load creator tracks.' })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/youtube/channels/resolve') {
    try {
      const body = await readJsonBody(req) as { input?: unknown }
      if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 300) return sendJson(res, 400, { error: 'Enter a YouTube channel URL, @handle, or channel ID (up to 300 characters).' })
      const channel = await resolveYouTubeChannel(body.input)
      return sendJson(res, 200, { channel: { id: channel.id, name: channel.name, url: channel.url, thumbnail: channel.thumbnail, fetchedAt: channel.fetchedAt } })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not resolve this YouTube channel.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/youtube/following') {
    try {
      const body = await readJsonBody(req) as { channelIds?: unknown }
      if (!Array.isArray(body.channelIds) || body.channelIds.length > MAX_YOUTUBE_FOLLOWED_CREATORS || body.channelIds.some((id) => typeof id !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(id))) {
        return sendJson(res, 400, { error: `Provide up to ${MAX_YOUTUBE_FOLLOWED_CREATORS} valid YouTube channel IDs.` })
      }
      const result = await getFollowedChannelUploads([...new Set(body.channelIds as string[])])
      return sendJson(res, 200, result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load followed channel uploads.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/soundcloud/creators/resolve') {
    try {
      const body = await readJsonBody(req) as { input?: unknown }
      if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 300) return sendJson(res, 400, { error: 'Enter a SoundCloud profile URL (up to 300 characters).' })
      return sendJson(res, 200, { creator: await resolveSoundCloudCreator(body.input) })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not resolve this SoundCloud creator.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/soundcloud/followings/resolve') {
    try {
      const body = await readJsonBody(req) as { input?: unknown }
      if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 300) return sendJson(res, 400, { error: 'Enter a SoundCloud profile or following-list URL (up to 300 characters).' })
      return sendJson(res, 200, { creator: await resolveSoundCloudFollowingList(body.input) })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not resolve this SoundCloud following list.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (req.method === 'GET' && /^\/api\/soundcloud\/users\/\d{1,20}\/followings$/.test(url.pathname)) {
    const match = url.pathname.match(/^\/api\/soundcloud\/users\/(\d{1,20})\/followings$/)
    const creatorId = match?.[1] ?? ''
    const nextHref = url.searchParams.get('nextHref') ?? undefined
    if (nextHref && nextHref.length > 4096) return sendJson(res, 400, { error: 'Invalid SoundCloud following-list page link.' })
    try { return sendJson(res, 200, await getSoundCloudFollowings(creatorId, nextHref)) }
    catch (error) { return sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not load this SoundCloud following list.' }) }
  }
  if (req.method === 'POST' && url.pathname === '/api/soundcloud/following') {
    try {
      const body = await readJsonBody(req) as { creatorIds?: unknown }
      if (!Array.isArray(body.creatorIds) || body.creatorIds.length > MAX_SOUNDCLOUD_FOLLOWED_CREATORS || body.creatorIds.some((id) => typeof id !== 'string' || !/^\d{1,20}$/.test(id))) return sendJson(res, 400, { error: `Provide up to ${MAX_SOUNDCLOUD_FOLLOWED_CREATORS} valid SoundCloud creator IDs.` })
      return sendJson(res, 200, await getFollowedSoundCloudUploads([...new Set(body.creatorIds as string[])]))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load followed SoundCloud uploads.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/youtube/channels/uploads') {
    try {
      const body = await readJsonBody(req) as { channelId?: unknown; pageToken?: unknown }
      if (typeof body.channelId !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(body.channelId)) return sendJson(res, 400, { error: 'Provide a valid YouTube channel ID.' })
      if (body.pageToken !== undefined && (typeof body.pageToken !== 'string' || body.pageToken.length > 2048)) return sendJson(res, 400, { error: 'Invalid YouTube uploads page token.' })
      const result = await getChannelUploadPage(body.channelId, body.pageToken as string | undefined)
      return sendJson(res, 200, result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load channel uploads.'
      return sendJson(res, message.startsWith('Request body') ? 400 : 502, { error: message })
    }
  }
  if (serveStatic && (req.method === 'GET' || req.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    const filePath = path.resolve(distPath, relative)
    if (filePath.startsWith(`${distPath}${path.sep}`) && !relative.includes('\0')) {
      try {
        const data = await readFile(filePath)
        const ext = path.extname(filePath)
        const mime: Record<string, string> = {
          '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
          '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
          '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json; charset=utf-8',
        }
        res.writeHead(200, {
          'Content-Type': mime[ext] ?? 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : data)
        return
      } catch { /* Missing assets return a regular 404. */ }
    }
  }
  sendJson(res, 404, { error: 'Not found' })
})

await getPartyState()
server.listen(port, host, () => {
  console.log(`Local media API listening on http://${host}:${port}`)
  if (host === '0.0.0.0') console.log(`LAN party code: ${partyAccessCode}`)
})
