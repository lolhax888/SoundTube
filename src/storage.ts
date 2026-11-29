import type { MediaItem, Provider } from './types'
import type { DiscoveredItem, RecommendationFeedback } from './recommendations'
import { DISCOVERY_LIBRARY_MAX_ITEMS, DISCOVERY_LIBRARY_TTL } from './recommendations'
import { itemKey } from './media'
import type { FollowingCache, PlayedItem, SearchCache, SoundCloudFollowingCache } from './models'

// Keep the original key prefix so existing public-preview data survives the rename.
export const QUEUE_KEY = 'common-ground-public.queue.v1'
export const CURRENT_ITEM_KEY = 'common-ground-public.current-item.v1'
export const HISTORY_KEY = 'common-ground-public.history.v1'
export const HIDDEN_VIDEOS_KEY = 'common-ground-public.hidden-videos.v1'
export const SAVED_MIXES_KEY = 'common-ground-public.saved-mixes.v1'
export const FOLLOWED_CHANNELS_KEY = 'common-ground-public.followed-channels.v1'
export const FOLLOWING_CACHE_KEY = 'common-ground-public.following-cache.v2'
export const FOLLOWED_SOUNDCLOUD_CREATORS_KEY = 'common-ground-public.followed-soundcloud-creators.v1'
export const SOUNDCLOUD_FOLLOWING_CACHE_KEY = 'common-ground-public.soundcloud-following-cache.v1'
export const FOLLOWING_PREFERENCES_KEY = 'common-ground-public.following-preferences.v1'
export const SEARCH_PROVIDERS_KEY = 'common-ground-public.search-providers.v1'
export const SEARCH_CACHE_KEY = 'common-ground-public.search-cache.v1'
export const DISCOVERY_LIBRARY_KEY = 'common-ground-public.discovery-library.v1'
export const RECOMMENDATION_FEEDBACK_KEY = 'common-ground-public.recommendation-feedback.v1'

export const SEARCH_CACHE_TTL = 5 * 60 * 1000
export const SEARCH_CACHE_MAX_ENTRIES = 20
export const HISTORY_TTL = 30 * 24 * 60 * 60 * 1000
// Leave a day's margin before YouTube's 30-day API metadata limit.
const YOUTUBE_METADATA_TTL = 29 * 24 * 60 * 60 * 1000

export function sanitizeStoredMetadata<T>(value: T, omitYouTubeDetails = false): T {
  const now = Date.now()
  const visit = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(visit)
    if (!entry || typeof entry !== 'object') return entry
    const record = entry as Record<string, unknown>
    if (record.provider === 'youtube' && record.fetchedAt === 0 && record.title === 'YouTube video · details need refresh') return entry
    if (record.fetchedAt === 0 && record.name === 'YouTube channel · details need refresh') return entry
    if (record.provider === 'youtube' && typeof record.id === 'string'
      && typeof record.title === 'string' && typeof record.creator === 'string'
      && (omitYouTubeDetails || typeof record.fetchedAt !== 'number' || record.fetchedAt < now - YOUTUBE_METADATA_TTL || record.fetchedAt > now)) {
      return { id: record.id, provider: 'youtube', title: 'YouTube video · details need refresh', creator: 'YouTube', url: `https://www.youtube.com/watch?v=${encodeURIComponent(record.id)}`, thumbnail: '', fetchedAt: 0, ...(typeof record.playedAt === 'number' ? { playedAt: record.playedAt } : {}) }
    }
    if (typeof record.id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(record.id)
      && typeof record.name === 'string' && typeof record.url === 'string'
      && (omitYouTubeDetails || typeof record.fetchedAt !== 'number' || record.fetchedAt < now - YOUTUBE_METADATA_TTL || record.fetchedAt > now)) {
      return { id: record.id, name: 'YouTube channel · details need refresh', url: `https://www.youtube.com/channel/${record.id}`, thumbnail: '', fetchedAt: 0 }
    }
    return Object.fromEntries(Object.entries(record).map(([key, nested]) => [key, visit(nested)]))
  }
  return visit(value) as T
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    if (!value) return fallback
    const parsed = JSON.parse(value) as T
    const sanitized = sanitizeStoredMetadata(parsed)
    const serialized = JSON.stringify(sanitized)
    if (serialized !== value) localStorage.setItem(key, serialized)
    return sanitized
  } catch { return fallback }
}

export function loadSearchProviders(): Provider[] {
  const stored = readJson<unknown>(SEARCH_PROVIDERS_KEY, null)
  if (!Array.isArray(stored)) return ['youtube', 'soundcloud']
  return (['youtube', 'soundcloud'] as Provider[]).filter((provider) => stored.includes(provider))
}

export function searchCacheKey(query: string, providers: Provider[]) {
  const orderedProviders = (['youtube', 'soundcloud'] as Provider[]).filter((provider) => providers.includes(provider))
  return JSON.stringify([query.trim().toLocaleLowerCase(), orderedProviders])
}

export function writeSearchCache(key: string, response: import('./types').SearchResponse) {
  try {
    const cache = readJson<SearchCache>(SEARCH_CACHE_KEY, {})
    const fresh = Object.fromEntries(Object.entries(cache).filter(([, entry]) => Date.now() - entry.fetchedAt < SEARCH_CACHE_TTL))
    fresh[key] = { fetchedAt: Date.now(), response }
    const bounded = Object.fromEntries(Object.entries(fresh).sort(([, a], [, b]) => b.fetchedAt - a.fetchedAt).slice(0, SEARCH_CACHE_MAX_ENTRIES))
    localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(bounded))
  } catch { /* Ignore unavailable or full local storage. */ }
}

export function loadDiscoveryLibrary(): DiscoveredItem[] {
  const cutoff = Date.now() - DISCOVERY_LIBRARY_TTL
  const existing = readJson<DiscoveredItem[]>(DISCOVERY_LIBRARY_KEY, []).filter((entry) => entry?.item?.id && entry.seenAt > cutoff)
  const discovered = new Map(existing.map((entry) => [itemKey(entry.item), entry]))
  const searchCache = readJson<SearchCache>(SEARCH_CACHE_KEY, {})
  Object.values(searchCache).filter((entry) => Date.now() - entry.fetchedAt < SEARCH_CACHE_TTL).forEach(({ response }) => {
    (response.searchedProviders ?? ['youtube', 'soundcloud']).forEach((provider) => response.providers[provider]?.items.forEach((item) => discovered.set(itemKey(item), { item, seenAt: Date.now() })))
  })
  const youtubeFollowing = readJson<FollowingCache | null>(FOLLOWING_CACHE_KEY, null)
  if (youtubeFollowing && Date.now() - youtubeFollowing.fetchedAt < 10 * 60 * 1000) youtubeFollowing.items.forEach((item) => discovered.set(itemKey(item), { item, seenAt: Date.now() }))
  const soundcloudFollowing = readJson<SoundCloudFollowingCache | null>(SOUNDCLOUD_FOLLOWING_CACHE_KEY, null)
  if (soundcloudFollowing && Date.now() - soundcloudFollowing.fetchedAt < 10 * 60 * 1000) soundcloudFollowing.items.forEach((item) => discovered.set(itemKey(item), { item, seenAt: Date.now() }))
  return [...discovered.values()].sort((a, b) => b.seenAt - a.seenAt).slice(0, DISCOVERY_LIBRARY_MAX_ITEMS)
}

export function loadHistory(): PlayedItem[] {
  const cutoff = Date.now() - HISTORY_TTL
  return readJson<PlayedItem[]>(HISTORY_KEY, []).filter((item) => item.playedAt > cutoff)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isMediaItem(value: unknown): value is MediaItem {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.length > 0
    && (value.provider === 'youtube' || value.provider === 'soundcloud')
    && typeof value.title === 'string' && typeof value.creator === 'string'
    && typeof value.url === 'string' && typeof value.thumbnail === 'string'
}

export function loadRecommendationFeedback(): RecommendationFeedback {
  const stored = readJson<unknown>(RECOMMENDATION_FEEDBACK_KEY, {})
  if (!isRecord(stored)) return {}
  return Object.fromEntries(Object.entries(stored).filter(([, entry]) => isRecord(entry)
    && isMediaItem(entry.item) && (entry.rating === 'more' || entry.rating === 'less')
    && typeof entry.ratedAt === 'number' && Number.isFinite(entry.ratedAt))) as RecommendationFeedback
}

export function loadCurrentItem(): MediaItem | null {
  const item = readJson<unknown>(CURRENT_ITEM_KEY, null)
  return isMediaItem(item) ? item : null
}
