import type { MediaItem, Provider, SearchProviderResult, SearchResponse } from './types'

export type PlayedItem = MediaItem & { playedAt: number }
export type HiddenVideo = { item: MediaItem; hiddenAt: number }
export type SavedMix = { id: string; name: string; savedAt: number; items: MediaItem[] }
export type FollowedChannel = { id: string; name: string; url: string; thumbnail: string; fetchedAt?: number }
export type FollowingCache = { channelIds: string[]; fetchedAt: number; items: MediaItem[]; failedChannelIds: string[] }
export type FollowedSoundCloudCreator = FollowedChannel
export type SoundCloudFollowingCache = { creatorIds: string[]; fetchedAt: number; items: MediaItem[]; failedCreatorIds: string[] }
export type LibraryCreator = FollowedChannel & { provider: Provider }
export type CachedSearch = { fetchedAt: number; response: SearchResponse }
export type SearchCache = Record<string, CachedSearch>
export type ListeningSuggestion = { label: string; query: string; reason: string }
export type CreatorFeed = { provider: Provider; creatorId: string; creator: string; creatorUrl?: string; result: SearchProviderResult; loading: boolean; error: string }
