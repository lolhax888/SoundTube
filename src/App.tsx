import { useEffect, useMemo, useRef, useState } from 'react'
import type { MediaItem, Provider, SearchProviderResult, SearchResponse } from './types'
import { buildTrackRecommendations, DISCOVERY_LIBRARY_MAX_ITEMS, guessStyles } from './recommendations'
import type { DiscoveredItem, RecommendationFeedback } from './recommendations'
import Player from './components/Player'
import TrackRows from './components/TrackRows'
import { Icon, ProviderCredits, ProviderMark } from './components/Icons'
import { itemKey } from './media'
import { CURRENT_ITEM_KEY, DISCOVERY_LIBRARY_KEY, FOLLOWED_CHANNELS_KEY, FOLLOWED_SOUNDCLOUD_CREATORS_KEY, FOLLOWING_CACHE_KEY, FOLLOWING_PREFERENCES_KEY, HISTORY_KEY, HISTORY_TTL, HIDDEN_VIDEOS_KEY, QUEUE_KEY, RECOMMENDATION_FEEDBACK_KEY, SAVED_MIXES_KEY, SEARCH_CACHE_KEY, SEARCH_CACHE_TTL, SEARCH_PROVIDERS_KEY, SOUNDCLOUD_FOLLOWING_CACHE_KEY, loadCurrentItem, loadDiscoveryLibrary, loadHistory, loadRecommendationFeedback, loadSearchProviders, readJson, searchCacheKey, writeSearchCache, isMediaItem, isRecord, sanitizeStoredMetadata } from './storage'
import type { CreatorFeed, FollowedChannel, FollowedSoundCloudCreator, FollowingCache, HiddenVideo, LibraryCreator, ListeningSuggestion, PlayedItem, SavedMix, SearchCache, SoundCloudFollowingCache } from './models'
import { apiFetch, cancelJoinRequest, claimPartyHost as requestHostClaim, getJoinRequestStatus, joinParty as requestPartyJoin, mutateParty as requestPartyMutation, partyEvents, requestPartyJoin as submitJoinRequest, resolveJoinRequest, resumeParty as requestPartyResume, savePartySessionToken, savedPartyCode, type JoinRequestSummary, type PartyRole, type PartyState, type PartyMutation } from './party'
import { version as appVersion } from '../package.json'

const FOLLOWING_FEED_PAGE_SIZE = 50
type YouTubeQuotaStatus = { configured: boolean; searchCallsByApp: number; searchDailyLimit: number; estimatedSearchesLeft: number; searchExhausted: boolean; resetAt: number }
type UpdateStatus = { currentVersion: string; latestVersion: string | null; releaseUrl: string | null; releaseNotes: string; available: boolean; checkError: string; launcherReady: boolean; progress: { phase: 'idle' | 'downloading' | 'building' | 'restarting' | 'failed'; message: string; targetVersion?: string; updatedAt: number } }
const YOUTUBE_FOLLOW_LIMIT = 100
const SOUNDCLOUD_FOLLOW_LIMIT = 200
// The Data API does not expose a Shorts flag. Use the user's preferred
// approximation for channel uploads: clear labels or a duration under 1 min.
const isLikelyYouTubeShort = (item: MediaItem) => item.provider === 'youtube' && (
  (typeof item.durationSec === 'number' && item.durationSec < 60)
  ||
  /#shorts?\b/i.test(item.title)
  || /(?:\(|\[)(?:youtube\s+)?shorts?(?:\)|\])/i.test(item.title)
  || /#shorts?\b/i.test(item.description?.split('\n', 1)[0] ?? '')
)
type FollowingPreferences = { youtubeVisibleCount: number; soundCloudVisibleCount: number; youtubeExpanded: boolean; soundCloudExpanded: boolean }
const loadFollowingPreferences = (): FollowingPreferences => {
  const value = readJson<Partial<FollowingPreferences>>(FOLLOWING_PREFERENCES_KEY, {})
  const validCount = (count: unknown) => typeof count === 'number' && Number.isFinite(count) ? Math.max(FOLLOWING_FEED_PAGE_SIZE, Math.min(10_000, Math.floor(count))) : FOLLOWING_FEED_PAGE_SIZE
  return { youtubeVisibleCount: validCount(value.youtubeVisibleCount), soundCloudVisibleCount: validCount(value.soundCloudVisibleCount), youtubeExpanded: value.youtubeExpanded === true, soundCloudExpanded: value.soundCloudExpanded === true }
}
const feedFreshnessLabel = (fetchedAt: number | null, loading: boolean) => {
  if (!fetchedAt) return loading ? 'Updating feed…' : 'Not refreshed yet'
  const minutes = Math.max(0, Math.floor((Date.now() - fetchedAt) / 60_000))
  const updated = minutes === 0 ? 'Updated just now' : `Updated ${minutes} min ago`
  return loading ? `Refreshing · ${updated.toLocaleLowerCase()}` : updated
}
type LocalBackup = {
  // Older public-preview backups used the original app marker.
  app: 'soundtube' | 'common-ground'
  version: 1
  exportedAt: string
  data: {
    queue: MediaItem[]
    current?: MediaItem | null
    history: PlayedItem[]
    hiddenVideos: HiddenVideo[]
    savedMixes: SavedMix[]
    followedChannels: FollowedChannel[]
    followedSoundCloudCreators: FollowedSoundCloudCreator[]
    discoveryLibrary: DiscoveredItem[]
    searchProviders: Provider[]
    recommendationFeedback?: RecommendationFeedback
  }
}
function requireBackupArray<T>(value: unknown, label: string, validate: (entry: unknown) => entry is T): T[] {
  if (!Array.isArray(value) || value.some((entry) => !validate(entry))) throw new Error(`The backup has invalid ${label} data.`)
  return value
}

function parseLocalBackup(value: unknown): LocalBackup['data'] {
  if (!isRecord(value) || (value.app !== 'soundtube' && value.app !== 'common-ground') || value.version !== 1 || !isRecord(value.data)) {
    throw new Error('This file is not a supported SoundTube backup.')
  }
  const data = value.data
  if (data.current !== undefined && data.current !== null && !isMediaItem(data.current)) throw new Error('The backup has invalid current playback data.')
  const mediaItems = (entry: unknown): entry is MediaItem => isMediaItem(entry)
  const mixes = requireBackupArray(data.savedMixes, 'saved mix', (entry): entry is SavedMix => isRecord(entry)
    && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.savedAt === 'number'
    && Array.isArray(entry.items) && entry.items.every(mediaItems))
  const followedChannels = requireBackupArray(data.followedChannels, 'YouTube follow', (entry): entry is FollowedChannel => isRecord(entry)
    && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.url === 'string' && typeof entry.thumbnail === 'string')
  const followedSoundCloudCreators = requireBackupArray(data.followedSoundCloudCreators, 'SoundCloud follow', (entry): entry is FollowedSoundCloudCreator => isRecord(entry)
    && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.url === 'string' && typeof entry.thumbnail === 'string')
  const feedback = data.recommendationFeedback === undefined ? {} : data.recommendationFeedback
  if (!isRecord(feedback) || Object.values(feedback).some((entry) => !isRecord(entry) || !isMediaItem(entry.item)
    || (entry.rating !== 'more' && entry.rating !== 'less') || typeof entry.ratedAt !== 'number' || !Number.isFinite(entry.ratedAt))) {
    throw new Error('The backup has invalid recommendation feedback data.')
  }
  return {
    queue: requireBackupArray(data.queue, 'queue', mediaItems),
    current: data.current === undefined ? null : data.current as MediaItem | null,
    history: requireBackupArray(data.history, 'history', (entry): entry is PlayedItem => isMediaItem(entry) && typeof (entry as PlayedItem).playedAt === 'number' && Number.isFinite((entry as PlayedItem).playedAt)),
    hiddenVideos: requireBackupArray(data.hiddenVideos, 'hidden video', (entry): entry is HiddenVideo => isRecord(entry) && isMediaItem(entry.item) && typeof entry.hiddenAt === 'number' && Number.isFinite(entry.hiddenAt)),
    savedMixes: mixes,
    followedChannels,
    followedSoundCloudCreators,
    discoveryLibrary: requireBackupArray(data.discoveryLibrary, 'discovery library', (entry): entry is DiscoveredItem => isRecord(entry) && isMediaItem(entry.item) && typeof entry.seenAt === 'number' && Number.isFinite(entry.seenAt)),
    searchProviders: requireBackupArray(data.searchProviders, 'search preferences', (entry): entry is Provider => entry === 'youtube' || entry === 'soundcloud'),
    recommendationFeedback: feedback as RecommendationFeedback,
  }
}

export default function App() {
  const [query, setQuery] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [searchAttempt, setSearchAttempt] = useState(0)
  const [selectedSearchProviders, setSelectedSearchProviders] = useState<Provider[]>(loadSearchProviders)
  const [submittedSearchProviders, setSubmittedSearchProviders] = useState<Provider[]>(loadSearchProviders)
  const [activeView, setActiveView] = useState<'discover' | 'following' | 'for-you'>('discover')
  const [followedChannels, setFollowedChannels] = useState<FollowedChannel[]>(() => readJson(FOLLOWED_CHANNELS_KEY, []))
  const [followedSoundCloudCreators, setFollowedSoundCloudCreators] = useState<FollowedSoundCloudCreator[]>(() => readJson(FOLLOWED_SOUNDCLOUD_CREATORS_KEY, []))
  const [channelInput, setChannelInput] = useState('')
  const [channelError, setChannelError] = useState('')
  const [channelBusy, setChannelBusy] = useState(false)
  const [followingItems, setFollowingItems] = useState<MediaItem[]>([])
  const [followingVisibleCount, setFollowingVisibleCount] = useState(() => loadFollowingPreferences().youtubeVisibleCount)
  const [youtubeUploadsExpanded, setYoutubeUploadsExpanded] = useState(() => loadFollowingPreferences().youtubeExpanded)
  const [youtubeFollowedListExpanded, setYoutubeFollowedListExpanded] = useState(false)
  const [followingLoading, setFollowingLoading] = useState(false)
  const [followingFetchedAt, setFollowingFetchedAt] = useState<number | null>(null)
  const [followingError, setFollowingError] = useState('')
  const [failedChannelIds, setFailedChannelIds] = useState<string[]>([])
  const [soundCloudInput, setSoundCloudInput] = useState('')
  const [soundCloudError, setSoundCloudError] = useState('')
  const [soundCloudBusy, setSoundCloudBusy] = useState(false)
  const [soundCloudFollowingItems, setSoundCloudFollowingItems] = useState<MediaItem[]>([])
  const [soundCloudFollowingVisibleCount, setSoundCloudFollowingVisibleCount] = useState(() => loadFollowingPreferences().soundCloudVisibleCount)
  const [soundCloudUploadsExpanded, setSoundCloudUploadsExpanded] = useState(() => loadFollowingPreferences().soundCloudExpanded)
  const [soundCloudFollowedListExpanded, setSoundCloudFollowedListExpanded] = useState(false)
  const [soundCloudFollowingLoading, setSoundCloudFollowingLoading] = useState(false)
  const [soundCloudFollowingFetchedAt, setSoundCloudFollowingFetchedAt] = useState<number | null>(null)
  const [followingCreatorFilter, setFollowingCreatorFilter] = useState('')
  const [soundCloudFollowingError, setSoundCloudFollowingError] = useState('')
  const [failedSoundCloudCreatorIds, setFailedSoundCloudCreatorIds] = useState<string[]>([])
  const [soundCloudImportInput, setSoundCloudImportInput] = useState('')
  const [soundCloudImportOwner, setSoundCloudImportOwner] = useState<FollowedSoundCloudCreator | null>(null)
  const [soundCloudImportCreators, setSoundCloudImportCreators] = useState<FollowedSoundCloudCreator[]>([])
  const [soundCloudImportSelected, setSoundCloudImportSelected] = useState<Set<string>>(() => new Set())
  const [hideAlreadyFollowedCreators, setHideAlreadyFollowedCreators] = useState(true)
  const [soundCloudImportNextHref, setSoundCloudImportNextHref] = useState('')
  const [soundCloudImportLoading, setSoundCloudImportLoading] = useState(false)
  const [soundCloudImportError, setSoundCloudImportError] = useState('')
  const [selectedChannel, setSelectedChannel] = useState<LibraryCreator | null>(null)
  const [channelLibraryReturnView, setChannelLibraryReturnView] = useState<'discover' | 'following' | 'for-you'>('following')
  const [channelLibraryItems, setChannelLibraryItems] = useState<MediaItem[]>([])
  const [channelLibraryNextPage, setChannelLibraryNextPage] = useState('')
  const [channelLibraryLoading, setChannelLibraryLoading] = useState(false)
  const [channelLibraryError, setChannelLibraryError] = useState('')
  const [hideMarkedShorts, setHideMarkedShorts] = useState(true)
  const [backupMessage, setBackupMessage] = useState('')
  const backupFileInput = useRef<HTMLInputElement>(null)
  const [response, setResponse] = useState<SearchResponse | null>(null)
  const [discoveryLibrary, setDiscoveryLibrary] = useState<DiscoveredItem[]>(loadDiscoveryLibrary)
  const [recommendationFeedback, setRecommendationFeedback] = useState<RecommendationFeedback>(loadRecommendationFeedback)
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [queue, setQueue] = useState<MediaItem[]>(() => readJson(QUEUE_KEY, []))
  const [savedMixes, setSavedMixes] = useState<SavedMix[]>(() => readJson(SAVED_MIXES_KEY, []))
  const [history, setHistory] = useState<PlayedItem[]>(loadHistory)
  const [hiddenVideos, setHiddenVideos] = useState<HiddenVideo[]>(() => readJson(HIDDEN_VIDEOS_KEY, []))
  const [current, setCurrent] = useState<MediaItem | null>(loadCurrentItem)
  const [autoplayCurrent, setAutoplayCurrent] = useState(false)
  const [playbackRestored, setPlaybackRestored] = useState(() => Boolean(loadCurrentItem()))
  const [activeSuggestion, setActiveSuggestion] = useState<ListeningSuggestion | null>(null)
  const [playbackIssue, setPlaybackIssue] = useState('')
  const [playbackIssueItem, setPlaybackIssueItem] = useState<MediaItem | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [hiddenVideosOpen, setHiddenVideosOpen] = useState(false)
  const [activeFilter, setActiveFilter] = useState<'all' | Provider>('all')
  const [health, setHealth] = useState<{ youtube: boolean; soundcloud: boolean } | null>(null)
  const [youtubeQuota, setYoutubeQuota] = useState<YouTubeQuotaStatus | null>(null)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [updateError, setUpdateError] = useState('')
  const [updateNotice, setUpdateNotice] = useState('')
  const [updateBusy, setUpdateBusy] = useState(false)
  const [dismissedUpdate, setDismissedUpdate] = useState(() => sessionStorage.getItem('soundtube-dismissed-update') ?? '')
  const [partyCodeInput, setPartyCodeInput] = useState(savedPartyCode)
  const [partyToken, setPartyToken] = useState('')
  const [partyRole, setPartyRole] = useState<PartyRole | null>(null)
  const [partyJoinOpen, setPartyJoinOpen] = useState(false)
  const [partyError, setPartyError] = useState('')
  const [partyBusy, setPartyBusy] = useState(false)
  const [partyOnline, setPartyOnline] = useState(false)
  const [partyAccessCode, setPartyAccessCode] = useState('')
  const [partyHostConnected, setPartyHostConnected] = useState(false)
  const [partyActionError, setPartyActionError] = useState('')
  const [joinRequestName, setJoinRequestName] = useState('')
  const [joinRequestToken, setJoinRequestToken] = useState('')
  const [pendingJoinRequests, setPendingJoinRequests] = useState<JoinRequestSummary[]>([])
  const [joinDecisionBusy, setJoinDecisionBusy] = useState<string | null>(null)
  const [guestMobileSection, setGuestMobileSection] = useState<'browse' | 'queue'>('browse')
  const [draggedQueueKey, setDraggedQueueKey] = useState<string | null>(null)
  const [dragOverQueue, setDragOverQueue] = useState<{ key: string; position: 'before' | 'after' } | null>(null)
  const [creatorFeed, setCreatorFeed] = useState<CreatorFeed | null>(null)
  const [pageLoading, setPageLoading] = useState<Provider | null>(null)
  const [pageErrors, setPageErrors] = useState<Partial<Record<Provider, string>>>({})
  const [unplayableKeys, setUnplayableKeys] = useState<Set<string>>(() => new Set())
  const [savedMixesOpen, setSavedMixesOpen] = useState(false)
  const [saveMixOpen, setSaveMixOpen] = useState(false)
  const [saveMixName, setSaveMixName] = useState('')
  const [editingMixId, setEditingMixId] = useState<string | null>(null)
  const [editingMixName, setEditingMixName] = useState('')
  const searchSeq = useRef(0)
  const creatorSeq = useRef(0)
  const followingSeq = useRef(0)
  const soundCloudFollowingSeq = useRef(0)
  const channelLibrarySeq = useRef(0)
  const forceSearchRef = useRef(false)
  const currentRef = useRef<MediaItem | null>(current)
  const hiddenVideoKeys = useMemo(() => new Set(hiddenVideos.map(({ item }) => itemKey(item))), [hiddenVideos])
  currentRef.current = current

  const exportLocalBackup = () => {
    const backup: LocalBackup = {
      app: 'soundtube',
      version: 1,
      exportedAt: new Date().toISOString(),
      data: {
        queue,
        current,
        history: history.filter((item) => item.playedAt > Date.now() - HISTORY_TTL),
        hiddenVideos,
        savedMixes,
        followedChannels,
        followedSoundCloudCreators,
        discoveryLibrary,
        searchProviders: selectedSearchProviders,
        recommendationFeedback,
      },
    }
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(sanitizeStoredMetadata(backup, true), null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = blobUrl
    link.download = `soundtube-backup-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
    setBackupMessage('Backup downloaded. Keep the file somewhere safe.')
  }

  const importLocalBackup = (file?: File) => {
    if (!file) return
    setBackupMessage('')
    if (file.size > 15 * 1024 * 1024) {
      setBackupMessage('That backup is larger than 15 MB and was not imported.')
      if (backupFileInput.current) backupFileInput.current.value = ''
      return
    }
    void file.text().then((contents) => {
      const incoming = parseLocalBackup(sanitizeStoredMetadata(JSON.parse(contents) as unknown))
      const mergeByKey = <T,>(existing: T[], additions: T[], getKey: (entry: T) => string) => {
        const merged = new Map(existing.map((entry) => [getKey(entry), entry]))
        additions.forEach((entry) => { if (!merged.has(getKey(entry))) merged.set(getKey(entry), entry) })
        return [...merged.values()]
      }
      const queueNext = mergeByKey(queue, incoming.queue, itemKey)
      const currentNext = current ?? incoming.current ?? null
      const historyNext = mergeByKey(history, incoming.history, (item) => `${itemKey(item)}:${item.playedAt}`).sort((a, b) => b.playedAt - a.playedAt).filter((item) => item.playedAt > Date.now() - HISTORY_TTL)
      const hiddenVideosNext = mergeByKey(hiddenVideos, incoming.hiddenVideos, (entry) => itemKey(entry.item))
      const savedMixesNext = mergeByKey(savedMixes, incoming.savedMixes, (mix) => mix.id)
      const followedChannelsNext = mergeByKey(followedChannels, incoming.followedChannels, (channel) => channel.id)
      const followedSoundCloudNext = mergeByKey(followedSoundCloudCreators, incoming.followedSoundCloudCreators, (creator) => creator.id)
      if (followedChannelsNext.length > YOUTUBE_FOLLOW_LIMIT || followedSoundCloudNext.length > SOUNDCLOUD_FOLLOW_LIMIT) throw new Error('The combined backup would exceed a platform follow limit. Remove some follows, then import again.')
      const discoveryNext = mergeByKey(discoveryLibrary, incoming.discoveryLibrary, (entry) => itemKey(entry.item)).sort((a, b) => b.seenAt - a.seenAt).slice(0, DISCOVERY_LIBRARY_MAX_ITEMS)
      const feedbackNext = { ...(incoming.recommendationFeedback ?? {}), ...recommendationFeedback }
      const providersNext = incoming.searchProviders.length ? incoming.searchProviders : selectedSearchProviders
      const updates: Array<[string, string]> = [
        [QUEUE_KEY, JSON.stringify(queueNext)], [CURRENT_ITEM_KEY, JSON.stringify(currentNext)], [HISTORY_KEY, JSON.stringify(historyNext)], [HIDDEN_VIDEOS_KEY, JSON.stringify(hiddenVideosNext)],
        [SAVED_MIXES_KEY, JSON.stringify(savedMixesNext)], [FOLLOWED_CHANNELS_KEY, JSON.stringify(followedChannelsNext)],
        [FOLLOWED_SOUNDCLOUD_CREATORS_KEY, JSON.stringify(followedSoundCloudNext)], [DISCOVERY_LIBRARY_KEY, JSON.stringify(discoveryNext)],
        [SEARCH_PROVIDERS_KEY, JSON.stringify(providersNext)], [RECOMMENDATION_FEEDBACK_KEY, JSON.stringify(feedbackNext)],
      ]
      const previous = updates.map(([key]) => [key, localStorage.getItem(key)] as const)
      try { updates.forEach(([key, value]) => localStorage.setItem(key, value)) }
      catch (error) {
        previous.forEach(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value))
        throw error
      }
      setQueue(queueNext)
      setCurrent(currentNext)
      setAutoplayCurrent(false)
      setHistory(historyNext)
      setHiddenVideos(hiddenVideosNext)
      setSavedMixes(savedMixesNext)
      setFollowedChannels(followedChannelsNext)
      setFollowedSoundCloudCreators(followedSoundCloudNext)
      setDiscoveryLibrary(discoveryNext)
      setRecommendationFeedback(feedbackNext)
      setSelectedSearchProviders(providersNext)
      setBackupMessage(`Backup merged successfully: ${followedChannelsNext.length} YouTube follows, ${followedSoundCloudNext.length} SoundCloud follows, and ${savedMixesNext.length} saved mixes.`)
    }).catch((error: unknown) => {
      setBackupMessage(error instanceof Error ? error.message : 'Could not read this backup file.')
    }).finally(() => {
      if (backupFileInput.current) backupFileInput.current.value = ''
    })
  }

  useEffect(() => { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)) }, [queue])
  useEffect(() => { if (current) localStorage.setItem(CURRENT_ITEM_KEY, JSON.stringify(current)); else localStorage.removeItem(CURRENT_ITEM_KEY) }, [current])
  useEffect(() => { localStorage.setItem(HIDDEN_VIDEOS_KEY, JSON.stringify(hiddenVideos)) }, [hiddenVideos])
  useEffect(() => { localStorage.setItem(SAVED_MIXES_KEY, JSON.stringify(savedMixes)) }, [savedMixes])
  useEffect(() => { localStorage.setItem(FOLLOWED_CHANNELS_KEY, JSON.stringify(followedChannels)) }, [followedChannels])
  useEffect(() => { localStorage.setItem(FOLLOWED_SOUNDCLOUD_CREATORS_KEY, JSON.stringify(followedSoundCloudCreators)) }, [followedSoundCloudCreators])
  useEffect(() => { localStorage.setItem(FOLLOWING_PREFERENCES_KEY, JSON.stringify({ youtubeVisibleCount: followingVisibleCount, soundCloudVisibleCount: soundCloudFollowingVisibleCount, youtubeExpanded: youtubeUploadsExpanded, soundCloudExpanded: soundCloudUploadsExpanded } satisfies FollowingPreferences)) }, [followingVisibleCount, soundCloudFollowingVisibleCount, youtubeUploadsExpanded, soundCloudUploadsExpanded])
  useEffect(() => { localStorage.setItem(DISCOVERY_LIBRARY_KEY, JSON.stringify(discoveryLibrary)) }, [discoveryLibrary])
  useEffect(() => { localStorage.setItem(RECOMMENDATION_FEEDBACK_KEY, JSON.stringify(recommendationFeedback)) }, [recommendationFeedback])
  useEffect(() => {
    const timer = window.setInterval(() => {
      setQueue((old) => sanitizeStoredMetadata(old))
      setCurrent((old) => sanitizeStoredMetadata(old))
      setSavedMixes((old) => sanitizeStoredMetadata(old))
      setHiddenVideos((old) => sanitizeStoredMetadata(old))
      setHistory((old) => sanitizeStoredMetadata(old))
      setDiscoveryLibrary((old) => sanitizeStoredMetadata(old))
      setRecommendationFeedback((old) => sanitizeStoredMetadata(old))
      setFollowedChannels((old) => sanitizeStoredMetadata(old))
      setResponse((old) => sanitizeStoredMetadata(old))
      setFollowingItems((old) => sanitizeStoredMetadata(old))
      setCreatorFeed((old) => sanitizeStoredMetadata(old))
      setChannelLibraryItems((old) => sanitizeStoredMetadata(old))
    }, 60 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [])
  const rememberDiscoveredItems = (items: MediaItem[]) => {
    if (!items.length) return
    const seenAt = Date.now()
    setDiscoveryLibrary((old) => {
      const known = new Map(old.map((entry) => [itemKey(entry.item), entry]))
      items.forEach((item) => known.set(itemKey(item), { item, seenAt }))
      return [...known.values()].sort((a, b) => b.seenAt - a.seenAt).slice(0, DISCOVERY_LIBRARY_MAX_ITEMS)
    })
  }
  useEffect(() => { localStorage.setItem(SEARCH_PROVIDERS_KEY, JSON.stringify(selectedSearchProviders)) }, [selectedSearchProviders])
  useEffect(() => {
    const fresh = history.filter((item) => item.playedAt > Date.now() - HISTORY_TTL)
    setHistory(fresh)
    localStorage.setItem(HISTORY_KEY, JSON.stringify(fresh))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    void apiFetch('/api/health').then((r) => r.json()).then((data) => setHealth(data.providers)).catch(() => setHealth(null))
  }, [])
  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const response = await apiFetch('/api/youtube/quota')
        if (!response.ok) return
        const data = await response.json() as YouTubeQuotaStatus
        if (active) setYoutubeQuota(data)
      } catch { /* The status is optional while the local server reconnects. */ }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 15_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [partyToken])
  useEffect(() => {
    if (partyRole !== 'host' || !partyToken) return
    let active = true
    const refresh = async () => {
      try {
        const response = await apiFetch('/api/update/status')
        if (!response.ok) return
        const data = await response.json() as UpdateStatus
        if (!active) return
        const requested = sessionStorage.getItem('soundtube-update-target')
        if (requested && requested === data.currentVersion) {
          sessionStorage.removeItem('soundtube-update-target')
          window.location.reload()
          return
        }
        setUpdateStatus(data)
      } catch { /* Keep the last status while the server restarts. */ }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [partyRole, partyToken])
  const installUpdate = async () => {
    if (!updateStatus?.available || !updateStatus.latestVersion) return
    if (!window.confirm(`Install SoundTube ${updateStatus.latestVersion}? Playback will pause while the host builds and restarts the update.`)) return
    setUpdateBusy(true)
    setUpdateError('')
    try {
      const response = await apiFetch('/api/update/install', { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'Could not start the update.')
      sessionStorage.setItem('soundtube-update-target', data.targetVersion)
      setUpdateStatus((current) => current ? { ...current, progress: { phase: 'downloading', message: `Downloading ${data.targetVersion}…`, targetVersion: data.targetVersion, updatedAt: Date.now() } } : current)
    } catch (error) {
      setUpdateError(error instanceof Error ? error.message : 'Could not start the update.')
    } finally { setUpdateBusy(false) }
  }
  const checkForUpdates = async () => {
    setUpdateError('')
    setUpdateNotice('')
    setDismissedUpdate('')
    sessionStorage.removeItem('soundtube-dismissed-update')
    try {
      const response = await apiFetch('/api/update/status?refresh=1')
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'Could not check for updates.')
      setUpdateStatus(data as UpdateStatus)
      if (data.checkError) setUpdateError(data.checkError)
      else if (!data.available) setUpdateNotice('SoundTube is up to date.')
    } catch (error) {
      setUpdateError(error instanceof Error ? error.message : 'Could not check for updates.')
    }
  }
  useEffect(() => {
    creatorSeq.current += 1
    setCreatorFeed(null)
    setPageErrors({})
    const term = searchTerm.trim()
    const sequence = ++searchSeq.current
    if (term.length < 2) { setResponse(null); setLoading(false); setSearchError(''); return }
    const bypassCache = forceSearchRef.current
    forceSearchRef.current = false
    const cacheKey = searchCacheKey(term, submittedSearchProviders)
    if (!bypassCache) {
      const cached = readJson<SearchCache>(SEARCH_CACHE_KEY, {})[cacheKey]
      if (cached && Date.now() - cached.fetchedAt < SEARCH_CACHE_TTL && submittedSearchProviders.every((provider) => cached.response.providers[provider]?.mode === 'live')) {
        setResponse(cached.response)
        setSearchError('')
        setLoading(false)
        return
      }
    }
    const controller = new AbortController()
    setLoading(true)
    setSearchError('')
    const timeout = window.setTimeout(() => {
      const providers = encodeURIComponent(submittedSearchProviders.join(','))
      void apiFetch(`/api/search?q=${encodeURIComponent(term)}&providers=${providers}`, { signal: controller.signal })
        .then(async (r) => { const body = await r.json(); if (!r.ok) throw new Error(body.error ?? 'Search failed'); return body as SearchResponse })
        .then((data) => {
          if (searchSeq.current === sequence) {
            setResponse(data)
            rememberDiscoveredItems((data.searchedProviders ?? submittedSearchProviders).flatMap((provider) => data.providers[provider].items))
            if ((data.searchedProviders ?? submittedSearchProviders).every((provider) => data.providers[provider].mode === 'live')) writeSearchCache(cacheKey, data)
          }
        })
        .catch((error: unknown) => { if (error instanceof Error && error.name !== 'AbortError' && searchSeq.current === sequence) setSearchError(error.message) })
        .finally(() => { if (searchSeq.current === sequence) setLoading(false) })
    }, 380)
    return () => { window.clearTimeout(timeout); controller.abort() }
  }, [searchTerm, searchAttempt, submittedSearchProviders])

  const loadFollowingFeed = async (force = false) => {
    const channelIds = followedChannels.map((channel) => channel.id)
    if (!channelIds.length) { setFollowingItems([]); setFailedChannelIds([]); setFollowingError(''); return }
    const cached = readJson<FollowingCache | null>(FOLLOWING_CACHE_KEY, null)
    const cacheMatches = cached && cached.channelIds.join(',') === channelIds.join(',')
    if (cacheMatches) {
      setFollowingItems(cached.items)
      setFailedChannelIds(cached.failedChannelIds)
      setFollowingFetchedAt(cached.fetchedAt)
      setFollowingError('')
      if (!force && Date.now() - cached.fetchedAt < 10 * 60 * 1000) return
    }
    const sequence = ++followingSeq.current
    setFollowingLoading(true)
    setFollowingError('')
    try {
      const response = await apiFetch('/api/youtube/following', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelIds }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not load followed channel uploads.')
      if (followingSeq.current !== sequence) return
      const items = body.items as MediaItem[]
      const failed = body.failedChannelIds as string[]
      const fetchedAt = Date.now()
      setFollowingItems(items)
      const channelDetails = new Map(items.filter((item) => item.creatorId).map((item) => [item.creatorId, item]))
      setFollowedChannels((old) => old.map((channel) => {
        const detail = channelDetails.get(channel.id)
        return detail ? { ...channel, name: detail.creator, url: detail.creatorUrl ?? channel.url, fetchedAt: detail.fetchedAt ?? fetchedAt } : channel
      }))
      rememberDiscoveredItems(items)
      setFailedChannelIds(failed)
      setFollowingFetchedAt(fetchedAt)
      localStorage.setItem(FOLLOWING_CACHE_KEY, JSON.stringify({ channelIds, fetchedAt, items, failedChannelIds: failed } satisfies FollowingCache))
    } catch (error) {
      if (followingSeq.current === sequence) setFollowingError(error instanceof Error ? error.message : 'Could not load followed channel uploads.')
    } finally { if (followingSeq.current === sequence) setFollowingLoading(false) }
  }
  const loadSoundCloudFollowingFeed = async (force = false) => {
    const creatorIds = followedSoundCloudCreators.map((creator) => creator.id)
    if (!creatorIds.length) { setSoundCloudFollowingItems([]); setFailedSoundCloudCreatorIds([]); setSoundCloudFollowingError(''); return }
    const cached = readJson<SoundCloudFollowingCache | null>(SOUNDCLOUD_FOLLOWING_CACHE_KEY, null)
    const cacheMatches = cached && cached.creatorIds.join(',') === creatorIds.join(',')
    if (cacheMatches) {
      setSoundCloudFollowingItems(cached.items); setFailedSoundCloudCreatorIds(cached.failedCreatorIds); setSoundCloudFollowingError('')
      setSoundCloudFollowingFetchedAt(cached.fetchedAt)
      if (!force && Date.now() - cached.fetchedAt < 10 * 60 * 1000) return
    }
    const sequence = ++soundCloudFollowingSeq.current
    setSoundCloudFollowingLoading(true); setSoundCloudFollowingError('')
    try {
      const response = await apiFetch('/api/soundcloud/following', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ creatorIds }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not load followed SoundCloud tracks.')
      if (soundCloudFollowingSeq.current !== sequence) return
      const items = body.items as MediaItem[]
      const failed = body.failedCreatorIds as string[]
      const fetchedAt = Date.now()
      setSoundCloudFollowingItems(items); setFailedSoundCloudCreatorIds(failed)
      setSoundCloudFollowingFetchedAt(fetchedAt)
      rememberDiscoveredItems(items)
      localStorage.setItem(SOUNDCLOUD_FOLLOWING_CACHE_KEY, JSON.stringify({ creatorIds, fetchedAt, items, failedCreatorIds: failed } satisfies SoundCloudFollowingCache))
    } catch (error) {
      if (soundCloudFollowingSeq.current === sequence) setSoundCloudFollowingError(error instanceof Error ? error.message : 'Could not load followed SoundCloud tracks.')
    } finally { if (soundCloudFollowingSeq.current === sequence) setSoundCloudFollowingLoading(false) }
  }
  const fetchChannelLibraryPage = async (channel: LibraryCreator, pageToken?: string, append = false) => {
    const sequence = append ? channelLibrarySeq.current : ++channelLibrarySeq.current
    setChannelLibraryLoading(true)
    setChannelLibraryError('')
    try {
      const params = new URLSearchParams({ provider: channel.provider, creatorId: channel.id })
      if (channel.provider === 'youtube' && pageToken) params.set('pageToken', pageToken)
      if (channel.provider === 'soundcloud' && pageToken) params.set('nextHref', pageToken)
      const response = channel.provider === 'youtube'
        ? await apiFetch('/api/youtube/channels/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelId: channel.id, pageToken }) })
        : await apiFetch(`/api/creator-tracks?${params}`)
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not load channel uploads.')
      if (channelLibrarySeq.current !== sequence) return
      const result = channel.provider === 'youtube' ? body : body.result
      const items = result.items as MediaItem[]
      setChannelLibraryItems((old) => append ? [...old, ...items.filter((item) => !old.some((existing) => itemKey(existing) === itemKey(item)))] : items)
      setChannelLibraryNextPage(channel.provider === 'youtube' ? result.nextPageToken ?? '' : result.nextHref ?? '')
    } catch (error) {
      if (channelLibrarySeq.current === sequence) setChannelLibraryError(error instanceof Error ? error.message : 'Could not load channel uploads.')
    } finally { if (channelLibrarySeq.current === sequence) setChannelLibraryLoading(false) }
  }
  const openChannelLibrary = (channel: LibraryCreator) => {
    setGuestMobileSection('browse')
    setHideMarkedShorts(true)
    setChannelLibraryReturnView(activeView)
    setActiveView('following')
    setSelectedChannel(channel)
    setChannelLibraryItems([])
    setChannelLibraryNextPage('')
    void fetchChannelLibraryPage(channel)
  }
  const openItemUploads = (item: MediaItem) => {
    if (!item.creatorId) return
    openChannelLibrary({ provider: item.provider, id: item.creatorId, name: item.creator, url: item.creatorUrl ?? (item.provider === 'youtube' ? `https://www.youtube.com/channel/${item.creatorId}` : 'https://soundcloud.com'), thumbnail: '' })
  }
  const leaveChannelLibrary = () => {
    if (!selectedChannel) return
    channelLibrarySeq.current += 1
    setSelectedChannel(null)
    setChannelLibraryLoading(false)
    setChannelLibraryError('')
  }
  const closeChannelLibrary = () => {
    leaveChannelLibrary()
    setActiveView(channelLibraryReturnView)
  }
  const loadMoreChannelVideos = () => {
    if (selectedChannel && channelLibraryNextPage && !channelLibraryLoading) void fetchChannelLibraryPage(selectedChannel, channelLibraryNextPage, true)
  }
  useEffect(() => {
    if (activeView === 'following') { void loadFollowingFeed(); void loadSoundCloudFollowingFeed() }
    // load when entering Following or changing the manually selected channels
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView, followedChannels, followedSoundCloudCreators])
  useEffect(() => {
    setFollowingItems((items) => items.filter((item) => !hiddenVideoKeys.has(itemKey(item)) && !unplayableKeys.has(itemKey(item))))
    setSoundCloudFollowingItems((items) => items.filter((item) => !hiddenVideoKeys.has(itemKey(item)) && !unplayableKeys.has(itemKey(item))))
  }, [hiddenVideoKeys, unplayableKeys])

  const knownItemKeys = useMemo(() => new Set([...history, ...queue, ...(current ? [current] : [])].map(itemKey)), [history, queue, current])
  const queuedItemKeys = useMemo(() => new Set(queue.map(itemKey)), [queue])
  const isSuggestionSearch = Boolean(activeSuggestion && activeSuggestion.query === searchTerm.trim())
  const getVisibleItems = (items: MediaItem[]) => items.filter((item) => !hiddenVideoKeys.has(itemKey(item)) && !unplayableKeys.has(itemKey(item)) && (!isSuggestionSearch || !knownItemKeys.has(itemKey(item))))
  const followingFilter = followingCreatorFilter.trim().toLocaleLowerCase()
  const filteredFollowingItems = followingItems.filter((item) => !followingFilter || item.creator.toLocaleLowerCase().includes(followingFilter))
  const filteredSoundCloudFollowingItems = soundCloudFollowingItems.filter((item) => !followingFilter || item.creator.toLocaleLowerCase().includes(followingFilter))
  const searchedProviders: Provider[] = response?.searchedProviders ?? submittedSearchProviders
  const count = response ? searchedProviders.reduce((total, provider) => total + getVisibleItems(response.providers[provider].items).length, 0) : 0
  const addToQueue = (item: MediaItem) => {
    if (partyToken) { void sendPartyMutation({ action: 'add', item }); return }
    setQueue((old) => {
    if (old.some((entry) => itemKey(entry) === itemKey(item)) || (currentRef.current && itemKey(currentRef.current) === itemKey(item))) return old
    return [...old, item]
    })
  }
  const playNextItem = (item: MediaItem) => {
    if (partyToken) { void sendPartyMutation({ action: 'play-next', item }); return }
    setQueue((old) => {
    if (currentRef.current && itemKey(currentRef.current) === itemKey(item)) return old
    const remaining = old.filter((entry) => itemKey(entry) !== itemKey(item))
    return [item, ...remaining]
    })
  }
  const playItem = (item: MediaItem) => {
    if (partyRole === 'guest') { void sendPartyMutation({ action: 'play', item }); return }
    setQueue((old) => old.filter((entry) => itemKey(entry) !== itemKey(item)))
    setPlaybackIssue('')
    setPlaybackIssueItem(null)
    setAutoplayCurrent(true)
    setPlaybackRestored(false)
    setCurrent(item)
    if (partyToken) void sendPartyMutation({ action: 'play', item })
  }
  const advanceQueue = (reason: 'ended' | 'manual-skip' | 'playback-error') => {
    const active = currentRef.current
    if (!active) return
    if (partyToken) {
      if (reason === 'ended') setPlaybackIssue('')
      else if (reason === 'manual-skip') setPlaybackIssue(`${active.title} skipped. Continuing with the shared queue.`)
      void sendPartyMutation({ action: 'skip' })
      return
    }
    const [next, ...upcoming] = queue
    setQueue(upcoming)
    setPlaybackIssueItem(null)
    setAutoplayCurrent(Boolean(next))
    setPlaybackRestored(false)
    setCurrent(next ?? null)
    if (reason === 'ended') setPlaybackIssue('')
    else {
      const action = reason === 'playback-error' ? 'couldn’t play and was skipped' : 'skipped'
      const continuation = upcoming.length ? 'Continuing with the next queue item.' : 'No more items are queued.'
      setPlaybackIssue(`${active.title} ${action}. ${continuation}`)
    }
  }
  const handlePlaybackIssue = (message: string, shouldSkip = false, errorCode?: number | 'made-for-kids') => {
    if (!shouldSkip) { setPlaybackIssue(message); setPlaybackIssueItem(null); return }
    const failedItem = currentRef.current
    const embeddingRestricted = Boolean(failedItem && failedItem.provider === 'youtube' && (errorCode === 101 || errorCode === 150))
    const madeForKids = Boolean(failedItem && failedItem.provider === 'youtube' && errorCode === 'made-for-kids')
    if ((embeddingRestricted || madeForKids) && failedItem) {
      setHiddenVideos((old) => old.some(({ item }) => itemKey(item) === itemKey(failedItem)) ? old : [{ item: failedItem, hiddenAt: Date.now() }, ...old])
    } else if (failedItem) setUnplayableKeys((old) => new Set(old).add(itemKey(failedItem)))
    advanceQueue('playback-error')
    if ((embeddingRestricted || madeForKids) && failedItem) {
      const continuation = queue.length > 0 ? 'Continuing with the next queue item.' : 'No more items are queued.'
      setPlaybackIssue(madeForKids
        ? `${failedItem.title} is marked Made for Kids. It was hidden from future results and skipped. ${continuation}`
        : `${failedItem.title} cannot play in the embedded player because embedding is restricted. It was hidden from future results and skipped. ${continuation}`)
      setPlaybackIssueItem(failedItem)
    }
  }
  const recordPlay = () => {
    const item = currentRef.current
    if (!item) return
    setHistory((old) => {
      if (old[0] && itemKey(old[0]) === itemKey(item) && Date.now() - old[0].playedAt < 10 * 60 * 1000) return old
      const next = [{ ...item, playedAt: Date.now() }, ...old].slice(0, 30)
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
      return next
    })
  }
  const moveQueueItem = (index: number, direction: -1 | 1) => {
    if (partyToken) {
      const target = index + direction
      if (target >= 0 && target < queue.length) void sendPartyMutation({ action: 'reorder', sourceKey: itemKey(queue[index]), targetKey: itemKey(queue[target]), position: direction < 0 ? 'before' : 'after' })
      return
    }
    setQueue((old) => {
    const next = [...old]
    const target = index + direction
    if (target < 0 || target >= next.length) return old
    ;[next[index], next[target]] = [next[target], next[index]]
    return next
    })
  }
  const reorderQueueItem = (sourceKey: string, targetKey: string, position: 'before' | 'after') => {
    if (partyToken) { void sendPartyMutation({ action: 'reorder', sourceKey, targetKey, position }); return }
    setQueue((old) => {
    const from = old.findIndex((item) => itemKey(item) === sourceKey)
    const to = old.findIndex((item) => itemKey(item) === targetKey)
    if (from < 0 || to < 0 || from === to) return old
    const next = [...old]
    const [moved] = next.splice(from, 1)
    const targetIndex = next.findIndex((item) => itemKey(item) === targetKey)
    next.splice(targetIndex + (position === 'after' ? 1 : 0), 0, moved)
    return next
    })
  }
  const applyPartySnapshot = (snapshot: PartyState, role = partyRole) => {
    const currentKey = currentRef.current ? itemKey(currentRef.current) : ''
    const nextKey = snapshot.current ? itemKey(snapshot.current) : ''
    const changedCurrent = currentKey !== nextKey
    setQueue(snapshot.queue)
    setCurrent(snapshot.current)
    setPartyHostConnected(snapshot.hostConnected)
    setPendingJoinRequests(role === 'host' ? snapshot.joinRequests ?? [] : [])
    if (role === 'host' && changedCurrent) setAutoplayCurrent(Boolean(snapshot.current))
    setPartyOnline(true)
  }
  const sendPartyMutation = async (mutation: PartyMutation) => {
    if (!partyToken) return null
    try {
      const snapshot = await requestPartyMutation(partyToken, mutation)
      applyPartySnapshot(snapshot)
      setPartyError('')
      setPartyActionError('')
      return snapshot
    } catch (error) {
      setPartyActionError(error instanceof Error ? error.message : 'Could not update the shared queue.')
      return null
    }
  }
  const connectToParty = async (code = partyCodeInput) => {
    setPartyBusy(true)
    setPartyError('')
    try {
      const result = await requestPartyJoin(code)
      if (joinRequestToken) { void cancelJoinRequest(joinRequestToken); setJoinRequestToken('') }
      setPartyToken(result.token)
      setPartyRole(result.role)
      if (result.role === 'host') setPartyAccessCode(code.trim().toUpperCase())
      setPartyCodeInput(code.trim().toUpperCase())
      applyPartySnapshot(result.state, result.role)
      if (result.role === 'host' && !result.state.current && result.state.queue.length === 0) {
        const initialized = await requestPartyMutation(result.token, { action: 'hydrate', current, queue })
        applyPartySnapshot(initialized, result.role)
      }
      setPartyJoinOpen(false)
    } catch (error) {
      setPartyError(error instanceof Error ? error.message : 'Could not join the party.')
    } finally { setPartyBusy(false) }
  }
  const askToJoin = async () => {
    setPartyBusy(true)
    setPartyError('')
    try {
      const result = await submitJoinRequest(joinRequestName)
      setJoinRequestToken(result.requestToken)
    } catch (error) {
      setPartyError(error instanceof Error ? error.message : 'Could not request access.')
    } finally { setPartyBusy(false) }
  }
  const closePartyJoin = () => {
    if (joinRequestToken) { void cancelJoinRequest(joinRequestToken); setJoinRequestToken('') }
    setPartyJoinOpen(false)
  }
  const decideJoinRequest = async (id: string, approve: boolean) => {
    if (!partyToken) return
    setJoinDecisionBusy(id)
    setPartyActionError('')
    try { await resolveJoinRequest(partyToken, id, approve) }
    catch (error) { setPartyActionError(error instanceof Error ? error.message : 'Could not decide join request.') }
    finally { setJoinDecisionBusy(null) }
  }
  useEffect(() => {
    if (!joinRequestToken) return
    let cancelled = false
    let timer: number | undefined
    const check = async () => {
      try {
        const result = await getJoinRequestStatus(joinRequestToken)
        if (cancelled) return
        if (result.status === 'approved' && result.token && result.state) {
          savePartySessionToken(result.token)
          setPartyToken(result.token)
          setPartyRole('guest')
          applyPartySnapshot(result.state, 'guest')
          setPartyJoinOpen(false)
          setPartyError('')
          setJoinRequestToken('')
          return
        }
        if (result.status === 'declined' || result.status === 'expired') {
          setPartyError(result.status === 'declined' ? 'The host declined your request.' : 'Your request expired. Ask again or enter the party code.')
          setJoinRequestToken('')
          return
        }
      } catch (error) {
        if (cancelled) return
        setPartyError(error instanceof Error ? error.message : 'Could not check the request.')
      }
      timer = window.setTimeout(check, 2000)
    }
    timer = window.setTimeout(check, 1500)
    return () => { cancelled = true; window.clearTimeout(timer) }
    // The request token identifies one pending request; party state updates arrive separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinRequestToken])
  useEffect(() => {
    let cancelled = false
    let retryTimer: number | undefined
    const initialize = async () => { try {
      const result = await requestHostClaim()
      if (cancelled) return
      if (result) {
        setPartyToken(result.token)
        setPartyRole('host')
        setPartyAccessCode(result.code)
        applyPartySnapshot(result.state, 'host')
        if (!result.state.current && result.state.queue.length === 0) {
          const initialized = await requestPartyMutation(result.token, { action: 'hydrate', current, queue })
          if (cancelled) return
          applyPartySnapshot(initialized, 'host')
        }
      } else {
        const resumed = await requestPartyResume()
        if (cancelled) return
        if (resumed) {
          setPartyToken(resumed.token)
          setPartyRole('guest')
          applyPartySnapshot(resumed.state, 'guest')
          return
        }
        const code = savedPartyCode()
        if (code) void connectToParty(code)
      }
    } catch {
      if (!cancelled) retryTimer = window.setTimeout(initialize, 3000)
    } }
    void initialize()
    return () => { cancelled = true; window.clearTimeout(retryTimer) }
    // Initialize the party once when this browser opens the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!partyToken) return
    let cancelled = false
    let retryTimer: number | undefined
    let close = () => {}
    const reconnect = async () => {
      try {
        const result = partyRole === 'host' ? await requestHostClaim() : await requestPartyResume() ?? (savedPartyCode() ? await requestPartyJoin(savedPartyCode()) : null)
        if (cancelled) return
        if (!result) {
          setPartyToken('')
          setPartyRole(null)
          setPartyJoinOpen(true)
          setPartyError('Your session expired. Request to join again or enter the party code.')
          return
        }
        setPartyToken(result.token)
        setPartyRole(result.role)
        if ('code' in result && typeof result.code === 'string') setPartyAccessCode(result.code)
        applyPartySnapshot(result.state, result.role)
        setPartyActionError('')
      } catch (error) {
        if (cancelled) return
        setPartyActionError(error instanceof Error ? error.message : 'Could not reconnect to the party.')
        retryTimer = window.setTimeout(reconnect, 3000)
      }
    }
    close = partyEvents(partyToken, (snapshot) => applyPartySnapshot(snapshot), () => {
      setPartyOnline(false)
      close()
      retryTimer = window.setTimeout(reconnect, 1500)
    })
    return () => { cancelled = true; window.clearTimeout(retryTimer); close() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyToken, partyRole])
  const hasNext = queue.length > 0
  const mixItems = [...(current ? [current] : []), ...queue]
  const openSaveMix = () => {
    const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date())
    setSaveMixName(`Mix ${dateLabel}`)
    setSavedMixesOpen(true)
    setSaveMixOpen(true)
  }
  const saveCurrentMix = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = saveMixName.trim()
    const items = mixItems
    if (!name || !items.length) return
    const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    setSavedMixes((old) => [{ id, name, savedAt: Date.now(), items }, ...old])
    setSaveMixOpen(false)
    setSaveMixName('')
  }
  const renameSavedMix = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = editingMixName.trim()
    if (!editingMixId || !name) return
    setSavedMixes((old) => old.map((mix) => mix.id === editingMixId ? { ...mix, name } : mix))
    setEditingMixId(null)
    setEditingMixName('')
  }
  const refreshSavedVideoDetails = async (items: MediaItem[]) => {
    const ids = [...new Set(items.filter((item) => item.provider === 'youtube' && item.fetchedAt === 0 && /^[A-Za-z0-9_-]{11}$/.test(item.id)).map((item) => item.id))]
    if (!ids.length) return items
    const fresh = new Map<string, MediaItem>()
    for (let index = 0; index < ids.length; index += 50) {
      const response = await apiFetch('/api/youtube/videos/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids.slice(index, index + 50) }) })
      const body = await response.json() as { items?: MediaItem[]; error?: string }
      if (!response.ok) throw new Error(body.error ?? 'Could not refresh saved videos.')
      body.items?.forEach((item) => fresh.set(item.id, item))
    }
    return items.map((item) => item.provider === 'youtube' && item.fetchedAt === 0 ? fresh.get(item.id) ?? item : item)
  }
  const loadSavedMix = async (mix: SavedMix) => {
    if (!mix.items.length) return
    let items = mix.items
    try { items = await refreshSavedVideoDetails(items) }
    catch (error) { setPlaybackIssue(error instanceof Error ? error.message : 'Could not refresh saved videos.'); return }
    if (partyToken) { void sendPartyMutation({ action: 'replace', current: items[0], queue: items.slice(1) }); return }
    setQueue(items.slice(1))
    setAutoplayCurrent(true)
    setPlaybackRestored(false)
    setCurrent(items[0])
    setPlaybackIssue('')
    setPlaybackIssueItem(null)
  }
  const loadNextSearchPage = async (provider: Provider) => {
    const result = response?.providers[provider]
    if (!result || pageLoading) return
    const sequence = searchSeq.current
    const searchedQuery = response.query
    setPageLoading(provider)
    setPageErrors((old) => ({ ...old, [provider]: '' }))
    const params = new URLSearchParams({ provider, q: response.query })
    if (provider === 'youtube' && result.nextPageToken) params.set('pageToken', result.nextPageToken)
    if (provider === 'soundcloud' && result.nextHref) params.set('nextHref', result.nextHref)
    try {
      const responsePage = await apiFetch(`/api/search/next?${params}`)
      const body = await responsePage.json()
      if (!responsePage.ok) throw new Error(body.error ?? 'Could not load more results.')
      const nextResult = body.result as SearchProviderResult
      if (searchSeq.current === sequence && response.query === searchedQuery) {
        rememberDiscoveredItems(nextResult.items)
        const updatedResponse: SearchResponse = { ...response, providers: { ...response.providers, [provider]: { ...response.providers[provider], ...nextResult, items: [...response.providers[provider].items, ...nextResult.items.filter((item) => !response.providers[provider].items.some((existing) => itemKey(existing) === itemKey(item)))] } } }
        setResponse(updatedResponse)
        writeSearchCache(searchCacheKey(updatedResponse.query, updatedResponse.searchedProviders ?? ['youtube', 'soundcloud']), updatedResponse)
      }
    } catch (error) {
      setPageErrors((old) => ({ ...old, [provider]: error instanceof Error ? error.message : 'Could not load more results.' }))
    } finally { setPageLoading(null) }
  }
  const openCreatorFeed = async (item: MediaItem) => {
    if (!item.creatorId) return
    leaveChannelLibrary()
    setGuestMobileSection('browse')
    setChannelError('')
    setActiveView('discover')
    setHistoryOpen(false)
    setHiddenVideosOpen(false)
    const sequence = ++creatorSeq.current
    setCreatorFeed({ provider: item.provider, creatorId: item.creatorId, creator: item.creator, creatorUrl: item.creatorUrl, result: { items: [], mode: 'live' }, loading: true, error: '' })
    const params = new URLSearchParams({ provider: item.provider, creatorId: item.creatorId })
    try {
      const res = await apiFetch(`/api/creator-tracks?${params}`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Could not load creator tracks.')
      if (creatorSeq.current === sequence) {
        const result = body.result as SearchProviderResult
        rememberDiscoveredItems(result.items)
        setCreatorFeed((old) => old ? { ...old, result, loading: false } : old)
      }
    } catch (error) {
      if (creatorSeq.current === sequence) setCreatorFeed((old) => old ? { ...old, loading: false, error: error instanceof Error ? error.message : 'Could not load creator tracks.' } : old)
    }
  }
  const addFollowedChannel = async (input = channelInput) => {
    if (channelBusy || followedChannels.length >= YOUTUBE_FOLLOW_LIMIT) return
    setChannelBusy(true)
    setChannelError('')
    try {
      const response = await apiFetch('/api/youtube/channels/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not resolve this channel.')
      const channel = body.channel as FollowedChannel
      if (followedChannels.some((entry) => entry.id === channel.id)) {
        setChannelError(`${channel.name} is already in your list.`)
      } else {
        setFollowedChannels((old) => [channel, ...old].slice(0, YOUTUBE_FOLLOW_LIMIT))
        setChannelInput('')
      }
    } catch (error) {
      setChannelError(error instanceof Error ? error.message : 'Could not add this channel.')
    } finally { setChannelBusy(false) }
  }
  const removeFollowedChannel = (id: string) => {
    setFollowedChannels((old) => old.filter((channel) => channel.id !== id))
    if (selectedChannel?.id === id) setSelectedChannel(null)
  }
  const addFollowedSoundCloudCreator = async (input = soundCloudInput) => {
    if (soundCloudBusy || followedSoundCloudCreators.length >= SOUNDCLOUD_FOLLOW_LIMIT) return
    setSoundCloudBusy(true); setSoundCloudError('')
    try {
      const response = await apiFetch('/api/soundcloud/creators/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not resolve this SoundCloud creator.')
      const creator = body.creator as FollowedSoundCloudCreator
      if (followedSoundCloudCreators.some((entry) => entry.id === creator.id)) setSoundCloudError(`${creator.name} is already in your list.`)
      else { setFollowedSoundCloudCreators((old) => [creator, ...old].slice(0, SOUNDCLOUD_FOLLOW_LIMIT)); setSoundCloudInput('') }
    } catch (error) { setSoundCloudError(error instanceof Error ? error.message : 'Could not add this creator.') }
    finally { setSoundCloudBusy(false) }
  }
  const removeFollowedSoundCloudCreator = (id: string) => {
    setFollowedSoundCloudCreators((old) => old.filter((creator) => creator.id !== id))
    if (selectedChannel?.provider === 'soundcloud' && selectedChannel.id === id) setSelectedChannel(null)
  }
  const loadSoundCloudFollowingList = async (creatorId: string, nextHref?: string, append = false) => {
    setSoundCloudImportLoading(true); setSoundCloudImportError('')
    try {
      const params = new URLSearchParams()
      if (nextHref) params.set('nextHref', nextHref)
      const response = await apiFetch(`/api/soundcloud/users/${encodeURIComponent(creatorId)}/followings?${params}`)
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not load this following list.')
      const creators = body.creators as FollowedSoundCloudCreator[]
      setSoundCloudImportCreators((old) => append ? [...old, ...creators.filter((creator) => !old.some((existing) => existing.id === creator.id))] : creators)
      setSoundCloudImportNextHref(body.nextHref ?? '')
    } catch (error) { setSoundCloudImportError(error instanceof Error ? error.message : 'Could not load this following list.') }
    finally { setSoundCloudImportLoading(false) }
  }
  const importSoundCloudFollowingList = async (input = soundCloudImportInput) => {
    setSoundCloudImportLoading(true); setSoundCloudImportError(''); setSoundCloudImportOwner(null); setSoundCloudImportCreators([]); setSoundCloudImportSelected(new Set()); setSoundCloudImportNextHref('')
    try {
      const response = await apiFetch('/api/soundcloud/followings/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not resolve this following list.')
      const owner = body.creator as FollowedSoundCloudCreator
      setSoundCloudImportOwner(owner)
      await loadSoundCloudFollowingList(owner.id)
    } catch (error) { setSoundCloudImportError(error instanceof Error ? error.message : 'Could not import this following list.') }
    finally { setSoundCloudImportLoading(false) }
  }
  const addSelectedSoundCloudImports = () => {
    const chosen = soundCloudImportCreators.filter((creator) => soundCloudImportSelected.has(creator.id) && !followedSoundCloudCreators.some((existing) => existing.id === creator.id))
    const availableSlots = Math.max(0, SOUNDCLOUD_FOLLOW_LIMIT - followedSoundCloudCreators.length)
    const additions = chosen.slice(0, availableSlots)
    if (!additions.length) {
      setSoundCloudImportError(availableSlots === 0 ? `Your SoundCloud creator list is full (${SOUNDCLOUD_FOLLOW_LIMIT}). Unfollow someone to make room.` : 'Select at least one creator you do not already follow.')
      return
    }
    setFollowedSoundCloudCreators((old) => [...additions, ...old].slice(0, SOUNDCLOUD_FOLLOW_LIMIT))
    setSoundCloudImportSelected(new Set())
    setSoundCloudImportError(chosen.length > additions.length ? `Added ${additions.length}. The ${SOUNDCLOUD_FOLLOW_LIMIT}-creator limit left ${chosen.length - additions.length} selected creator${chosen.length - additions.length === 1 ? '' : 's'} out.` : '')
  }
  const isCreatorFollowed = (item: MediaItem) => item.provider === 'youtube'
    ? followedChannels.some((channel) => channel.id === item.creatorId)
    : followedSoundCloudCreators.some((creator) => creator.id === item.creatorId)
  const toggleCreatorFollow = (item: MediaItem) => {
    if (!item.creatorId) return
    if (item.provider === 'youtube') {
      if (followedChannels.some((channel) => channel.id === item.creatorId)) removeFollowedChannel(item.creatorId)
      else if (followedChannels.length >= YOUTUBE_FOLLOW_LIMIT) setChannelError(`You can follow up to ${YOUTUBE_FOLLOW_LIMIT} YouTube channels.`)
      else setFollowedChannels((old) => [{ id: item.creatorId!, name: item.creator, url: item.creatorUrl ?? `https://www.youtube.com/channel/${item.creatorId}`, thumbnail: '', fetchedAt: item.fetchedAt ?? 0 }, ...old])
      return
    }
    if (followedSoundCloudCreators.some((creator) => creator.id === item.creatorId)) removeFollowedSoundCloudCreator(item.creatorId)
    else if (followedSoundCloudCreators.length >= SOUNDCLOUD_FOLLOW_LIMIT) setSoundCloudError(`You can follow up to ${SOUNDCLOUD_FOLLOW_LIMIT} SoundCloud creators.`)
    else setFollowedSoundCloudCreators((old) => [{ id: item.creatorId!, name: item.creator, url: item.creatorUrl ?? 'https://soundcloud.com', thumbnail: '' }, ...old])
  }
  const renderCreatorFollowButton = (item: MediaItem, compact = false) => {
    if (!item.creatorId) return null
    const followed = isCreatorFollowed(item)
    const limit = item.provider === 'youtube' ? YOUTUBE_FOLLOW_LIMIT : SOUNDCLOUD_FOLLOW_LIMIT
    const atLimit = item.provider === 'youtube' ? followedChannels.length >= limit : followedSoundCloudCreators.length >= limit
    return <button className={`follow-inline ${compact ? 'follow-inline-compact' : ''}`} onClick={() => toggleCreatorFollow(item)} disabled={!followed && atLimit} aria-label={`${followed ? 'Unfollow' : 'Follow'} ${item.creator}`} title={!followed && atLimit ? `Follow limit reached (${limit})` : undefined}>{followed ? 'Unfollow' : '＋ Follow'}</button>
  }
  const loadNextCreatorPage = async () => {
    if (!creatorFeed || creatorFeed.loading) return
    const feed = creatorFeed
    const sequence = creatorSeq.current
    setCreatorFeed((old) => old ? { ...old, loading: true, error: '' } : old)
    const params = new URLSearchParams({ provider: feed.provider, creatorId: feed.creatorId })
    if (feed.provider === 'youtube' && feed.result.nextPageToken) params.set('pageToken', feed.result.nextPageToken)
    if (feed.provider === 'soundcloud' && feed.result.nextHref) params.set('nextHref', feed.result.nextHref)
    try {
      const res = await apiFetch(`/api/creator-tracks?${params}`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Could not load more creator tracks.')
      const nextResult = body.result as SearchProviderResult
      if (creatorSeq.current === sequence) {
        rememberDiscoveredItems(nextResult.items)
        setCreatorFeed((old) => old ? { ...old, loading: false, result: { ...old.result, ...nextResult, items: [...old.result.items, ...nextResult.items.filter((item) => !old.result.items.some((existing) => itemKey(existing) === itemKey(item)))] } } : old)
      }
    } catch (error) {
      if (creatorSeq.current === sequence) setCreatorFeed((old) => old ? { ...old, loading: false, error: error instanceof Error ? error.message : 'Could not load more creator tracks.' } : old)
    }
  }
  const closeCreatorFeed = () => { creatorSeq.current += 1; setCreatorFeed(null) }
  const suggestionTerms = useMemo(() => {
    if (history.length === 0) return []
    const styleScores = new Map<string, number>()
    const creatorScores = new Map<string, { creator: string; score: number }>()
    history.slice(0, 20).forEach((item, index) => {
      const recencyWeight = 1 / (1 + index * 0.15)
      guessStyles(item).forEach((style) => styleScores.set(style, (styleScores.get(style) ?? 0) + recencyWeight))
      const normalizedCreator = item.creator.trim().toLowerCase()
      if (normalizedCreator && normalizedCreator !== 'youtube creator' && normalizedCreator !== 'soundcloud creator') {
        const entry = creatorScores.get(normalizedCreator) ?? { creator: item.creator.trim(), score: 0 }
        entry.score += recencyWeight
        creatorScores.set(normalizedCreator, entry)
      }
    })
    const topStyle = [...styleScores.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const topCreator = [...creatorScores.values()].sort((a, b) => b.score - a.score)[0]?.creator
    const latest = history[0]
    const suggestions: ListeningSuggestion[] = []
    if (topStyle) suggestions.push({ label: `More ${topStyle}`, query: `${topStyle} music`, reason: 'Style inferred from your recent listening history.' })
    if (topCreator) suggestions.push({ label: `More from ${topCreator}`, query: topCreator, reason: 'Artist or channel weighted by how recently and often you played it.' })
    if (latest.title) suggestions.push({ label: `Similar to ${latest.title}`, query: `${latest.title} ${latest.creator}`.trim(), reason: 'Search seeded by your latest listen.' })
    const uniqueQueries = new Set<string>()
    return suggestions.filter((suggestion) => {
      const normalizedQuery = suggestion.query.toLowerCase().trim()
      if (!normalizedQuery || uniqueQueries.has(normalizedQuery)) return false
      uniqueQueries.add(normalizedQuery)
      return true
    })
  }, [history])

  const recommendations = useMemo(() => buildTrackRecommendations({
    discoveryLibrary,
    followingItems,
    soundCloudFollowingItems,
    response,
    searchedProviders,
    creatorFeedItems: creatorFeed?.result.items ?? [],
    history,
    followedChannels,
    followedSoundCloudCreators,
    knownItemKeys,
    hiddenVideoKeys,
    unplayableKeys,
    recommendationFeedback,
  }), [discoveryLibrary, followingItems, soundCloudFollowingItems, response, searchedProviders, creatorFeed, history, followedChannels, followedSoundCloudCreators, knownItemKeys, hiddenVideoKeys, unplayableKeys, recommendationFeedback])

  const toggleRecommendationFeedback = (item: MediaItem, rating: 'more' | 'less') => setRecommendationFeedback((old) => {
    const key = itemKey(item)
    if (old[key]?.rating === rating) {
      const next = { ...old }
      delete next[key]
      return next
    }
    const updated = { ...old, [key]: { item, rating, ratedAt: Date.now() } }
    return Object.fromEntries(Object.entries(updated).sort((a, b) => b[1].ratedAt - a[1].ratedAt).slice(0, 200))
  })
  const renderTrackRows = (items: MediaItem[], provider: Provider, offset = 0, recommendationReasons?: Map<string, string>, showRecommendationFeedback = false) => <TrackRows
    items={items}
    provider={provider}
    offset={offset}
    recommendationReasons={recommendationReasons}
    recommendationFeedback={showRecommendationFeedback ? recommendationFeedback : undefined}
    onPlay={playItem}
    onAddToQueue={addToQueue}
    onPlayNext={playNextItem}
    currentItemKey={current ? itemKey(current) : undefined}
    queuedItemKeys={queuedItemKeys}
    onOpenCreator={(item) => { void openCreatorFeed(item) }}
    onOpenUploads={openItemUploads}
    renderFollowButton={renderCreatorFollowButton}
    onToggleRecommendationFeedback={showRecommendationFeedback ? toggleRecommendationFeedback : undefined}
  />
  const visibleCreatorItems = creatorFeed ? getVisibleItems(creatorFeed.result.items) : []
  const visibleChannelLibraryItems = channelLibraryItems.filter((item) => !hiddenVideoKeys.has(itemKey(item)) && !unplayableKeys.has(itemKey(item)) && (!hideMarkedShorts || !isLikelyYouTubeShort(item)))

  return <div className={`app-shell ${partyRole === 'guest' ? `guest-mode guest-mobile-${guestMobileSection}` : ''}`}>
    <aside className="sidebar">
      <a className="brand" href="#top" aria-label="SoundTube home"><span className="brand-symbol"><i /><i /><i /></span><span>sound<span className="brand-light">tube</span></span></a>
      <div className="side-label">YOUR SPACE</div>
      <button className={`side-link ${activeView === 'discover' ? 'selected' : ''}`} onClick={() => { leaveChannelLibrary(); setActiveView('discover'); setHistoryOpen(false); setHiddenVideosOpen(false) }}><span className="nav-icon"><Icon name="search" /></span>Discover</button>
      <button className={`side-link ${activeView === 'for-you' ? 'selected' : ''}`} onClick={() => { leaveChannelLibrary(); setActiveView('for-you'); setCreatorFeed(null); setHistoryOpen(false); setHiddenVideosOpen(false) }}><span className="nav-icon"><Icon name="spark" /></span>For you</button>
      <button className={`side-link ${activeView === 'following' ? 'selected' : ''}`} onClick={() => { leaveChannelLibrary(); setActiveView('following'); setCreatorFeed(null); setHistoryOpen(false); setHiddenVideosOpen(false) }}><span className="nav-icon"><Icon name="follow" /></span>Following<span className="side-count">{followedChannels.length + followedSoundCloudCreators.length}</span></button>
      <button className={`side-link ${historyOpen ? 'selected' : ''}`} onClick={() => { leaveChannelLibrary(); setActiveView('discover'); setCreatorFeed(null); setHiddenVideosOpen(false); setHistoryOpen((open) => !open) }}><span className="nav-icon"><Icon name="clock" /></span>Listening history</button>
      <button className={`side-link ${hiddenVideosOpen ? 'selected' : ''}`} onClick={() => { leaveChannelLibrary(); setActiveView('discover'); setCreatorFeed(null); setHistoryOpen(false); setHiddenVideosOpen((open) => !open) }} aria-expanded={hiddenVideosOpen}><span className="nav-icon"><Icon name="hidden" /></span>Hidden videos{hiddenVideos.length > 0 && <span className="side-count">{hiddenVideos.length}</span>}</button>
      <div className="sidebar-rule" />
      <div className="side-label">YOUR PLATFORMS</div>
      <div className="platform-connection"><span className="platform-dot youtube-dot" /><span>YouTube</span><span className={`connection ${health?.youtube ? 'connected' : ''}`} title={health?.youtube ? 'API key configured' : 'Demo mode'} /></div>
      <div className="platform-connection"><span className="platform-dot sc-dot" /><span>SoundCloud</span><span className={`connection ${health?.soundcloud ? 'connected' : ''}`} title={health?.soundcloud ? 'API credentials configured' : 'Demo mode'} /></div>
      <div className="sidebar-bottom"><div className="privacy-mark"><span className="privacy-orbit"><i /></span><div><b>Your listening data</b><span>History and follows stay in this browser</span></div></div>{partyRole === 'host' && <button className="check-updates-button" type="button" onClick={() => void checkForUpdates()}>Check for updates</button>}<div className="version-label">SOUNDTUBE <span>•</span> {updateStatus?.currentVersion ?? `v${appVersion}`}</div></div>
    </aside>

    <main id="top" className="main-area">
      <header className="topbar"><div className="breadcrumb">YOUR LISTENING SPACE <span>/</span> <b>{activeView === 'following' ? 'FOLLOWING' : activeView === 'for-you' ? 'FOR YOU' : 'DISCOVER'}</b></div><div className="topbar-right">{partyRole ? <span className={`party-status ${partyOnline ? 'online' : 'offline'}`}>{partyRole.toUpperCase()} · {partyOnline ? 'CONNECTED' : 'RECONNECTING'}</span> : <button className="party-join-button" onClick={() => { setPartyJoinOpen(true); setPartyError('') }}>Join party</button>}{partyRole === 'host' && partyAccessCode && <span className="party-code" title="Share this code with guests">CODE <b>{partyAccessCode}</b></span>}<span className="local-badge"><span /> {partyRole ? 'LOCAL NETWORK' : 'LOCAL ONLY'}</span><button className="avatar" aria-label="Local profile">Y</button></div></header>
      {partyRole && (!partyOnline || partyActionError || (partyRole === 'guest' && !partyHostConnected)) && <div className="party-connection-banner" role="status">{!partyOnline ? 'Connection lost. Reconnecting to the shared queue…' : partyRole === 'guest' && !partyHostConnected ? 'The host browser is disconnected. Queue changes are saved, but playback will resume when the host opens the app.' : ''}{partyActionError && <span>Party issue: {partyActionError}</span>}{partyRole === 'guest' && !partyOnline && <button type="button" onClick={() => { setPartyJoinOpen(true); setPartyError('') }}>Enter a new code</button>}</div>}
      {!partyRole && partyError && !partyJoinOpen && <div className="party-connection-banner" role="status">Could not connect to the party: {partyError} <button type="button" onClick={() => setPartyJoinOpen(true)}>Enter code</button></div>}
      {partyRole === 'host' && updateStatus?.available && updateStatus.latestVersion !== dismissedUpdate && <div className="update-banner" role="status"><div><b>SoundTube {updateStatus.latestVersion} is available</b><span>Current version: {updateStatus.currentVersion}. Your credentials and local server data stay in this installation.</span>{updateStatus.releaseUrl && <a href={updateStatus.releaseUrl} target="_blank" rel="noreferrer">Release details</a>}{!updateStatus.launcherReady && <a href="https://github.com/lolhax888/SoundTube/blob/main/docs/INSTALL-LINUX.md#updating" target="_blank" rel="noreferrer">Set up the update launcher</a>}</div><div className="update-banner-actions"><button type="button" onClick={() => { const version = updateStatus.latestVersion ?? ''; sessionStorage.setItem('soundtube-dismissed-update', version); setDismissedUpdate(version) }}>Later</button><button type="button" onClick={() => void installUpdate()} disabled={updateBusy || !updateStatus.launcherReady || updateStatus.progress.phase === 'downloading' || updateStatus.progress.phase === 'building' || updateStatus.progress.phase === 'restarting'}>{updateBusy ? 'Starting…' : updateStatus.launcherReady ? 'Update now' : 'Use the updated launcher'}</button></div></div>}
      {partyRole === 'host' && updateStatus && updateStatus.progress.phase !== 'idle' && <div className="update-progress" role="status">{updateStatus.progress.message}</div>}
      {partyRole === 'host' && updateStatus?.progress.phase === 'idle' && updateStatus.progress.message.startsWith('Updated to ') && Date.now() - updateStatus.progress.updatedAt < 60 * 60 * 1000 && <div className="update-progress" role="status">{updateStatus.progress.message}</div>}
      {partyRole === 'host' && updateError && <div className="update-progress" role="alert">{updateError}</div>}
      {partyRole === 'host' && updateNotice && <div className="update-progress" role="status">{updateNotice}</div>}
      {partyRole === 'guest' && current && <button className="guest-mobile-now" type="button" onClick={() => setGuestMobileSection('queue')}><img src={current.thumbnail} alt="" /><span><small>PLAYING ON HOST</small><b>{current.title}</b><em>{current.creator}</em></span><span aria-hidden="true">Queue →</span></button>}
      {partyJoinOpen && <div className="party-modal-backdrop" role="presentation"><form className="party-join-modal" onSubmit={(event) => { event.preventDefault(); void connectToParty() }}><button className="party-modal-close" type="button" aria-label="Close" onClick={closePartyJoin}>×</button><span className="eyebrow">SHARED LISTENING SESSION</span><h2>Join the party</h2><p>Enter the code shown on the playback computer, or ask the host to approve you.</p><label htmlFor="party-access-code">Party code</label><input id="party-access-code" value={partyCodeInput} onChange={(event) => setPartyCodeInput(event.target.value.toUpperCase())} minLength={12} maxLength={32} autoComplete="off" required /><button className="load-more" type="submit" disabled={partyBusy || partyCodeInput.trim().length < 12}>Join with code</button><div className="party-join-divider">OR ASK THE HOST</div><label htmlFor="party-guest-name">Your name (shown to the host)</label><input id="party-guest-name" value={joinRequestName} onChange={(event) => setJoinRequestName(event.target.value)} maxLength={32} autoComplete="name" placeholder="Your name" disabled={Boolean(joinRequestToken)} /><button className="party-request-button" type="button" disabled={partyBusy || Boolean(joinRequestToken) || joinRequestName.trim().length < 2} onClick={() => void askToJoin()}>{joinRequestToken ? 'Waiting for host approval…' : partyBusy ? 'Sending request…' : 'Request to join'}</button>{joinRequestToken && <button className="party-cancel-request" type="button" onClick={() => { void cancelJoinRequest(joinRequestToken); setJoinRequestToken(''); setPartyError('') }}>Cancel request</button>}{partyError && <span className="party-error" role="status">{partyError}</span>}</form></div>}
      {partyRole === 'host' && pendingJoinRequests.length > 0 && <div className="party-modal-backdrop"><section className="party-join-modal party-approval-modal" role="dialog" aria-modal="true" aria-label="Join requests"><span className="eyebrow">PARTY ACCESS</span><h2>Join requests</h2><p>Only approve requests you expect. Names are self-entered, and approved guests can control playback and the queue.</p><div className="party-request-list">{pendingJoinRequests.map((request) => <div className="party-request-row" key={request.id}><span>{request.name}</span><div><button type="button" disabled={joinDecisionBusy !== null} onClick={() => void decideJoinRequest(request.id, false)}>Decline</button><button type="button" disabled={joinDecisionBusy !== null} onClick={() => void decideJoinRequest(request.id, true)}>Approve</button></div></div>)}</div>{partyActionError && <span className="party-error" role="status">{partyActionError}</span>}</section></div>}
      {partyRole === 'guest' && <nav className="guest-mobile-nav" aria-label="Guest navigation"><button type="button" className={guestMobileSection === 'browse' && activeView === 'discover' ? 'active' : ''} onClick={() => { leaveChannelLibrary(); setGuestMobileSection('browse'); setActiveView('discover'); setHistoryOpen(false); setHiddenVideosOpen(false) }}><Icon name="search" size={19} /><span>Discover</span></button><button type="button" className={guestMobileSection === 'browse' && activeView === 'for-you' ? 'active' : ''} onClick={() => { leaveChannelLibrary(); setGuestMobileSection('browse'); setActiveView('for-you'); setCreatorFeed(null); setHistoryOpen(false); setHiddenVideosOpen(false) }}><Icon name="spark" size={19} /><span>For you</span></button><button type="button" className={guestMobileSection === 'browse' && activeView === 'following' ? 'active' : ''} onClick={() => { leaveChannelLibrary(); setGuestMobileSection('browse'); setActiveView('following'); setCreatorFeed(null); setHistoryOpen(false); setHiddenVideosOpen(false) }}><Icon name="follow" size={19} /><span>Following</span></button><button type="button" className={guestMobileSection === 'queue' ? 'active' : ''} onClick={() => setGuestMobileSection('queue')}><Icon name="music" size={19} /><span>Queue{queue.length ? ` · ${queue.length}` : ''}</span></button></nav>}
      <div className="content-grid">
        <section className="discovery-column">
          <div className="hero-copy"><div className="eyebrow"><span className="eyebrow-line" /> {activeView === 'following' ? 'NEW FROM YOUR CREATORS' : activeView === 'for-you' ? 'BASED ON YOUR LISTENING' : 'YOUTUBE + SOUNDCLOUD'}</div><h1>{activeView === 'following' ? <>Your channels,<br /><span>one feed.</span></> : activeView === 'for-you' ? <>Tracks picked<br /><span>for you.</span></> : <>Search both<br /><span>platforms.</span></>}</h1><p>{activeView === 'following' ? 'Latest uploads from creators you follow.' : activeView === 'for-you' ? 'Suggestions based on your listening, searches, and follows.' : 'Find tracks from both services and add them to one queue.'}</p></div>

          <form className="search-box" onSubmit={(event) => { event.preventDefault(); if (!selectedSearchProviders.length) return; leaveChannelLibrary(); setActiveView('discover'); setActiveSuggestion(null); setActiveFilter('all'); setSubmittedSearchProviders(selectedSearchProviders); setSearchTerm(query.trim()); setSearchAttempt((attempt) => attempt + 1) }}><Icon name="search" size={20} /><input value={query} onChange={(event) => { leaveChannelLibrary(); setActiveView('discover'); setActiveSuggestion(null); setQuery(event.target.value) }} placeholder="Artists, tracks, moods, anything..." aria-label="Search selected platforms" enterKeyHint="search" /><kbd aria-hidden="true">↵</kbd><button className="guest-mobile-search-button" type="submit" disabled={query.trim().length < 2 || !selectedSearchProviders.length}>Search</button></form>
          {activeView !== 'following' && <div className="search-meta"><span>SEARCH</span><label className="search-provider-toggle"><input type="checkbox" checked={selectedSearchProviders.includes('youtube')} onChange={(event) => setSelectedSearchProviders((old) => event.target.checked ? [...old, 'youtube'] : old.filter((provider) => provider !== 'youtube'))} /><ProviderMark provider="youtube" /></label><label className="search-provider-toggle"><input type="checkbox" checked={selectedSearchProviders.includes('soundcloud')} onChange={(event) => setSelectedSearchProviders((old) => event.target.checked ? [...old, 'soundcloud'] : old.filter((provider) => provider !== 'soundcloud'))} /><ProviderMark provider="soundcloud" /></label><span className="search-meta-note">{selectedSearchProviders.length ? 'Choices saved · repeat searches cached 5 min' : 'Select at least one platform'}</span></div>}
          {youtubeQuota?.configured && <div className="youtube-quota-strip" role="status"><b>YouTube search quota</b><span>{youtubeQuota.searchExhausted ? 'YouTube quota reached' : `About ${youtubeQuota.estimatedSearchesLeft} searches left`}</span><span>Resets in {(() => { const minutes = Math.max(0, Math.ceil((youtubeQuota.resetAt - Date.now()) / 60_000)); return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m` })()}</span><a href="https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas" target="_blank" rel="noreferrer">Exact usage in Google Cloud</a><small>SoundTube attempted {youtubeQuota.searchCallsByApp} of {youtubeQuota.searchDailyLimit} daily searches. Calls outside this app may change the actual balance.</small></div>}

          {activeView === 'discover' && suggestionTerms.length > 0 && <div className="suggestion-row"><span className="suggestion-label" title="Suggestions are generated locally from recent listening history, then searched across selected platforms."><Icon name="spark" size={15} /> FROM YOUR LISTENS</span>{suggestionTerms.slice(0, 3).map((suggestion) => <button key={suggestion.label} className={`suggestion-chip ${activeSuggestion?.label === suggestion.label && isSuggestionSearch ? 'selected' : ''}`} title={suggestion.reason} disabled={!selectedSearchProviders.length} onClick={() => { setActiveSuggestion(suggestion); setQuery(suggestion.query); setSubmittedSearchProviders(selectedSearchProviders); setActiveFilter('all'); setSearchTerm(suggestion.query); setSearchAttempt((attempt) => attempt + 1) }}>{suggestion.label}<Icon name="arrow" size={13} /></button>)}<button className="clear-history" onClick={() => { setHistory([]); setActiveSuggestion(null); localStorage.removeItem(HISTORY_KEY) }}>CLEAR</button></div>}

          {playbackIssue && <p className="playback-issue" role="status" aria-live="polite">{playbackIssue}{playbackIssueItem?.provider === 'youtube' && <> <a href={playbackIssueItem.url} target="_blank" rel="noreferrer">Open this video on YouTube</a></>}</p>}
          {current && <section className={`now-playing ${current.provider}`}>
            <div className="now-playing-heading"><div><span className="eyebrow"><span className="live-dot" /> {partyRole === 'guest' ? 'NOW PLAYING ON HOST' : 'NOW IN YOUR SPACE'}</span><h2>{current.title}</h2><p>{current.creatorId ? <span className="now-playing-creator-group"><button className="now-playing-creator creator-link" onClick={() => void openCreatorFeed(current)} title={`More from ${current.creator}`}>{current.creator}<Icon name="arrow" size={11} /></button>{renderCreatorFollowButton(current, true)}<button className="uploads-link" onClick={() => openItemUploads(current)}>View uploads</button></span> : current.creator} <span>·</span> <ProviderMark provider={current.provider} /></p></div><div className="player-actions"><button className="icon-button" onClick={() => advanceQueue('manual-skip')} aria-label="Skip to next queue item" title="Skip to next queue item" disabled={!hasNext}><Icon name="next" size={16} /></button><button className="icon-button dismiss-player" onClick={() => { if (partyToken) void sendPartyMutation({ action: 'stop' }); else { setCurrent(null); setAutoplayCurrent(false); setPlaybackRestored(false) } }} aria-label="Stop playback"><Icon name="close" /></button></div></div>
            {partyRole === 'guest' ? <div className="party-host-player-note"><Icon name="music" size={16} /> Playing on the host device</div> : <Player key={itemKey(current)} item={current} autoplay={autoplayCurrent} partyToken={partyToken} onEnded={() => advanceQueue('ended')} onStarted={() => { setPlaybackRestored(false); setPlaybackIssue(''); setPlaybackIssueItem(null); recordPlay() }} onPlaybackIssue={handlePlaybackIssue} />}
            {playbackRestored && <p className="playback-issue" role="status">Playback was restored after refresh. Press play in the player to resume.</p>}
            <a className="yt-open-link" href={current.url} target="_blank" rel="noreferrer">OPEN ON {current.provider === 'youtube' ? 'YOUTUBE' : 'SOUNDCLOUD'} <Icon name="arrow" size={13} /></a>
          </section>}

          {activeView === 'discover' && historyOpen && <section className="history-panel"><div className="section-heading"><div><span className="eyebrow">RECENTLY PLAYED</span><h2>Your listening trail</h2></div><button className="text-button" onClick={() => { setHistory([]); localStorage.removeItem(HISTORY_KEY) }}>Clear history</button></div>{history.length ? <div className="history-list">{history.slice(0, 6).map((item) => <div key={`${itemKey(item)}-${item.playedAt}`} className="history-item"><img src={item.thumbnail} alt="" /><span><button className="history-play" onClick={() => playItem(item)}>{item.title}</button><small>{item.creator}</small><a href={item.url} target="_blank" rel="noreferrer">Open on {item.provider === 'youtube' ? 'YouTube' : 'SoundCloud'}</a></span><ProviderMark provider={item.provider} /></div>)}</div> : <p className="muted-copy">Tracks you play here will show up, so your next discovery has somewhere to start.</p>}</section>}
          {activeView === 'discover' && hiddenVideosOpen && <section className="hidden-videos-panel"><div className="section-heading"><div><span className="eyebrow">PLAYBACK RESTRICTIONS</span><h2>Hidden videos</h2></div>{hiddenVideos.length > 0 && <button className="text-button" onClick={() => setHiddenVideos([])}>Clear list</button>}</div><p className="muted-copy">YouTube videos that cannot play here because of embedding or Made for Kids restrictions stay hidden on this device. Restore one here if its status changes later.</p>{hiddenVideos.length ? <div className="hidden-video-list">{hiddenVideos.map(({ item, hiddenAt }) => <div className="hidden-video-item" key={itemKey(item)}><img src={item.thumbnail} alt="" /><span><b title={item.title}>{item.title}</b><small>{item.creator} · hidden {new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(hiddenAt)}</small></span><button className="restore-video" onClick={() => setHiddenVideos((old) => old.filter((entry) => itemKey(entry.item) !== itemKey(item)))} aria-label={`Restore ${item.title} to search results`}>Restore</button></div>)}</div> : <p className="hidden-videos-empty">No videos hidden.</p>}</section>}

          {activeView === 'following' ? selectedChannel ? <>
            <div className="results-heading following-heading channel-library-heading"><div><span className="eyebrow">{selectedChannel.provider === 'youtube' ? 'CHANNEL LIBRARY' : 'CREATOR LIBRARY'}</span><h2>{selectedChannel.name}</h2><p>Browse this creator’s {selectedChannel.provider === 'youtube' ? 'videos' : 'tracks'}, ten at a time.</p></div><button className="text-button" onClick={closeChannelLibrary}>← Back to {channelLibraryReturnView === 'discover' ? 'Discover' : channelLibraryReturnView === 'for-you' ? 'For you' : 'Following'}</button></div>
            <section className="provider-section channel-library"><div className="provider-section-heading"><div className={`provider-icon ${selectedChannel.provider}`}><Icon name="music" size={18} /></div><div><h3>All uploads <span>{channelLibraryItems.length} loaded</span></h3><p>{selectedChannel.provider === 'youtube' ? 'CHANNEL UPLOADS' : 'CREATOR TRACKS'} · NEWEST FIRST</p></div><a href={selectedChannel.url} target="_blank" rel="noreferrer" className="provider-open">OPEN PROFILE <Icon name="arrow" size={13} /></a></div>
              {selectedChannel.provider === 'youtube' && <div className="uploads-filter-row"><button type="button" className={`uploads-shorts-toggle${hideMarkedShorts ? ' active' : ''}`} aria-pressed={hideMarkedShorts} onClick={() => setHideMarkedShorts((hidden) => !hidden)}><span aria-hidden="true">{hideMarkedShorts ? '✓' : ''}</span>Hide likely Shorts</button><small>Hides clear Shorts labels and videos under 1 minute.</small></div>}
              {channelLibraryLoading && !channelLibraryItems.length && <div className="loading-row"><span className="spinner" />Loading uploads<span className="loading-dots">...</span></div>}
              {channelLibraryError && <div className="error-banner"><b>Couldn’t load this creator’s uploads.</b><span>{channelLibraryError}</span></div>}
              {visibleChannelLibraryItems.length > 0 && renderTrackRows(visibleChannelLibraryItems, selectedChannel.provider)}
              {!channelLibraryLoading && !channelLibraryError && channelLibraryItems.length > 0 && visibleChannelLibraryItems.length === 0 && <div className="provider-message">{hideMarkedShorts && selectedChannel.provider === 'youtube' && channelLibraryItems.some(isLikelyYouTubeShort) ? 'No visible videos in the loaded uploads. Turn off the Shorts filter or load more.' : 'These uploads are hidden or can’t be played in the embedded player.'}</div>}
              {!channelLibraryLoading && !channelLibraryError && channelLibraryItems.length === 0 && !channelLibraryNextPage && <div className="provider-message">No playable uploads were found for this creator.</div>}
              {channelLibraryNextPage && <div className="pagination-row">{channelLibraryError && <span role="status">{channelLibraryError}</span>}<button className="load-more" onClick={loadMoreChannelVideos} disabled={channelLibraryLoading}>{channelLibraryLoading ? 'Loading…' : 'Load more uploads'}</button></div>}
            </section>
          </> : <>
            <div className="results-heading following-heading"><div><span className="eyebrow">YOUR CREATOR PICKS</span><h2>Following <span className="following-count">{followedChannels.length + followedSoundCloudCreators.length}</span></h2><p>Newest first, 50 uploads shown at a time per platform. Lists stay on this device.</p></div><button className="load-more" onClick={() => { void loadFollowingFeed(true); void loadSoundCloudFollowingFeed(true) }} disabled={(followingLoading || !followedChannels.length) && (soundCloudFollowingLoading || !followedSoundCloudCreators.length)}>Refresh feeds</button></div>
            <div className="following-filter-row"><label htmlFor="following-creator-filter">Filter uploads by creator</label><input id="following-creator-filter" value={followingCreatorFilter} onChange={(event) => setFollowingCreatorFilter(event.target.value)} placeholder="Filter uploads by creator…" /><button type="button" className="text-button" onClick={() => setFollowingCreatorFilter('')} disabled={!followingCreatorFilter}>Clear</button></div>
            {followingError && <div className="error-banner"><b>Couldn’t load your Following feed.</b><span>{followingError}</span></div>}
            {failedChannelIds.length > 0 && <div className="provider-message">Uploads could not be loaded for {failedChannelIds.length} channel{failedChannelIds.length === 1 ? '' : 's'}. Try refreshing the feed.</div>}
            {followingLoading && !followingItems.length && <div className="loading-row"><span className="spinner" />Loading recent uploads<span className="loading-dots">...</span></div>}
            {followingItems.length > 0 && <section className="provider-section following-feed"><div className="provider-section-heading"><div className="provider-icon youtube"><Icon name="music" size={18} /></div><div><h3>YouTube uploads <span>{Math.min(followingVisibleCount, filteredFollowingItems.length)} / {filteredFollowingItems.length}</span></h3><p>RECENT VIDEOS FROM YOUR CHANNELS</p><small className="feed-freshness">{feedFreshnessLabel(followingFetchedAt, followingLoading)}</small></div><button className="feed-collapse" aria-expanded={youtubeUploadsExpanded} aria-controls="youtube-following-uploads" onClick={() => setYoutubeUploadsExpanded((expanded) => !expanded)}>{youtubeUploadsExpanded ? 'Collapse −' : 'Expand +'}</button></div>{youtubeUploadsExpanded && <div id="youtube-following-uploads">{renderTrackRows(filteredFollowingItems.slice(0, followingVisibleCount), 'youtube')}{followingVisibleCount < filteredFollowingItems.length && <div className="pagination-row"><button className="load-more" onClick={() => setFollowingVisibleCount((count) => count + FOLLOWING_FEED_PAGE_SIZE)}>Load more YouTube uploads</button></div>}</div>}</section>}
            {!followingLoading && !followingError && followedChannels.length > 0 && followingItems.length === 0 && <div className="provider-message">No playable recent uploads found. Refresh later or follow another channel.</div>}
            {failedSoundCloudCreatorIds.length > 0 && <div className="provider-message">Tracks could not be loaded for {failedSoundCloudCreatorIds.length} SoundCloud creator{failedSoundCloudCreatorIds.length === 1 ? '' : 's'}. Try refreshing the feed.</div>}
            {soundCloudFollowingError && <div className="error-banner"><b>Couldn’t load your SoundCloud feed.</b><span>{soundCloudFollowingError}</span></div>}
            {soundCloudFollowingLoading && !soundCloudFollowingItems.length && followedSoundCloudCreators.length > 0 && <div className="loading-row"><span className="spinner" />Loading recent SoundCloud tracks<span className="loading-dots">...</span></div>}
            {soundCloudFollowingItems.length > 0 && <section className="provider-section following-feed"><div className="provider-section-heading"><div className="provider-icon soundcloud"><Icon name="music" size={18} /></div><div><h3>SoundCloud uploads <span>{Math.min(soundCloudFollowingVisibleCount, filteredSoundCloudFollowingItems.length)} / {filteredSoundCloudFollowingItems.length}</span></h3><p>RECENT TRACKS FROM YOUR CREATORS</p><small className="feed-freshness">{feedFreshnessLabel(soundCloudFollowingFetchedAt, soundCloudFollowingLoading)}</small></div><button className="feed-collapse" aria-expanded={soundCloudUploadsExpanded} aria-controls="soundcloud-following-uploads" onClick={() => setSoundCloudUploadsExpanded((expanded) => !expanded)}>{soundCloudUploadsExpanded ? 'Collapse −' : 'Expand +'}</button></div>{soundCloudUploadsExpanded && <div id="soundcloud-following-uploads">{renderTrackRows(filteredSoundCloudFollowingItems.slice(0, soundCloudFollowingVisibleCount), 'soundcloud')}{soundCloudFollowingVisibleCount < filteredSoundCloudFollowingItems.length && <div className="pagination-row"><button className="load-more" onClick={() => setSoundCloudFollowingVisibleCount((count) => count + FOLLOWING_FEED_PAGE_SIZE)}>Load more SoundCloud uploads</button></div>}</div>}</section>}
            {!soundCloudFollowingLoading && !soundCloudFollowingError && followedSoundCloudCreators.length > 0 && soundCloudFollowingItems.length === 0 && <div className="provider-message">No playable recent SoundCloud tracks found. Refresh later or follow another creator.</div>}
            {followingFilter && filteredFollowingItems.length === 0 && filteredSoundCloudFollowingItems.length === 0 && <div className="provider-message">No uploads from followed creators match “{followingCreatorFilter.trim()}”.</div>}
            <section className="following-manager">
              <div className="following-platform-heading"><div className="provider-icon youtube"><Icon name="music" size={18} /></div><b>YouTube channels</b><span>{followedChannels.length}/{YOUTUBE_FOLLOW_LIMIT}</span></div>
              <form className="follow-channel-form" onSubmit={(event) => { event.preventDefault(); void addFollowedChannel() }}><label htmlFor="follow-channel-input">Add a YouTube channel</label><div><input id="follow-channel-input" value={channelInput} onChange={(event) => setChannelInput(event.target.value)} placeholder="Paste a channel URL or @handle" maxLength={300} /><button type="submit" className="load-more" disabled={channelBusy || followedChannels.length >= YOUTUBE_FOLLOW_LIMIT || !channelInput.trim()}>{channelBusy ? 'Adding…' : <><Icon name="plus" size={15} /> Follow</>}</button></div><small>Use a youtube.com/@handle or /channel/ID link. Up to {YOUTUBE_FOLLOW_LIMIT} channels.</small>{channelError && <span className="follow-error" role="status">{channelError}</span>}</form>
              {followedChannels.length > 0 && <div className="followed-channel-list"><div className="followed-channel-list-heading"><span className="eyebrow">YOUTUBE CHANNELS · {followedChannels.length}/{YOUTUBE_FOLLOW_LIMIT}</span><button type="button" className="feed-collapse" aria-expanded={youtubeFollowedListExpanded} onClick={() => setYoutubeFollowedListExpanded((expanded) => !expanded)}>{youtubeFollowedListExpanded ? 'Collapse −' : 'Show channels +'}</button></div>{youtubeFollowedListExpanded && followedChannels.map((channel) => <div className="followed-channel" key={channel.id}><img src={channel.thumbnail} alt="" /><a href={channel.url} target="_blank" rel="noreferrer">{channel.name}</a><button className="channel-library-open" onClick={() => openChannelLibrary({ ...channel, provider: 'youtube' })}>View uploads</button><button className="text-button" onClick={() => removeFollowedChannel(channel.id)} aria-label={`Unfollow ${channel.name}`}>Unfollow</button></div>)}</div>}
            </section>
            <section className="following-manager following-soundcloud-manager">
              <div className="following-platform-heading"><div className="provider-icon soundcloud"><Icon name="music" size={18} /></div><b>SoundCloud creators</b><span>{followedSoundCloudCreators.length}/{SOUNDCLOUD_FOLLOW_LIMIT}</span></div>
              <div className="following-controls-stack">
                <form className="follow-channel-form" onSubmit={(event) => { event.preventDefault(); void addFollowedSoundCloudCreator() }}><label htmlFor="follow-soundcloud-input">Add a SoundCloud creator</label><div><input id="follow-soundcloud-input" value={soundCloudInput} onChange={(event) => setSoundCloudInput(event.target.value)} placeholder="soundcloud.com/creator" maxLength={300} /><button type="submit" className="load-more" disabled={soundCloudBusy || followedSoundCloudCreators.length >= SOUNDCLOUD_FOLLOW_LIMIT || !soundCloudInput.trim()}>{soundCloudBusy ? 'Adding…' : <><Icon name="plus" size={15} /> Follow</>}</button></div><small>Paste a public profile URL. Up to {SOUNDCLOUD_FOLLOW_LIMIT} creators.</small>{soundCloudError && <span className="follow-error" role="status">{soundCloudError}</span>}</form>
                <div className="following-import">
                <form className="follow-channel-form" onSubmit={(event) => { event.preventDefault(); void importSoundCloudFollowingList() }}><label htmlFor="soundcloud-import-input">Import from a public Following list</label><div><input id="soundcloud-import-input" value={soundCloudImportInput} onChange={(event) => setSoundCloudImportInput(event.target.value)} placeholder="soundcloud.com/creator/following" maxLength={300} /><button type="submit" className="load-more" disabled={soundCloudImportLoading || !soundCloudImportInput.trim()}>{soundCloudImportLoading ? 'Loading…' : 'Load list'}</button></div><small>Choose creators from a public list. This only adds them to this app.</small></form>
                {soundCloudImportError && <span className="follow-error" role="status">{soundCloudImportError}</span>}
                {soundCloudImportOwner && <><div className="following-import-heading"><span className="eyebrow">{soundCloudImportOwner.name} FOLLOWS · {soundCloudImportCreators.length} LOADED</span><button type="button" className="load-more" onClick={addSelectedSoundCloudImports} disabled={!soundCloudImportSelected.size || followedSoundCloudCreators.length >= SOUNDCLOUD_FOLLOW_LIMIT}>Add selected ({soundCloudImportSelected.size})</button></div><label className="hide-followed-toggle"><input type="checkbox" checked={hideAlreadyFollowedCreators} onChange={(event) => setHideAlreadyFollowedCreators(event.target.checked)} />Hide creators I already follow</label><div className="following-import-list">{soundCloudImportCreators.filter((creator) => !hideAlreadyFollowedCreators || !followedSoundCloudCreators.some((entry) => entry.id === creator.id)).map((creator) => {
                  const alreadyFollowed = followedSoundCloudCreators.some((entry) => entry.id === creator.id)
                  return <label className="following-import-row" key={creator.id}><input type="checkbox" checked={soundCloudImportSelected.has(creator.id)} disabled={alreadyFollowed || followedSoundCloudCreators.length >= SOUNDCLOUD_FOLLOW_LIMIT} onChange={(event) => setSoundCloudImportSelected((old) => { const next = new Set(old); if (event.target.checked) next.add(creator.id); else next.delete(creator.id); return next })} /><img src={creator.thumbnail} alt="" /><span>{creator.name}</span>{alreadyFollowed && <small>Following</small>}</label>
                })}</div>{soundCloudImportLoading && <span className="following-import-status">Loading creators…</span>}{soundCloudImportNextHref && <button type="button" className="text-button" onClick={() => void loadSoundCloudFollowingList(soundCloudImportOwner.id, soundCloudImportNextHref, true)} disabled={soundCloudImportLoading}>Load more creators</button>}</>}
                </div>
              </div>
              {followedSoundCloudCreators.length > 0 && <div className="followed-channel-list"><div className="followed-channel-list-heading"><span className="eyebrow">SOUNDCLOUD CREATORS · {followedSoundCloudCreators.length}/{SOUNDCLOUD_FOLLOW_LIMIT}</span><button type="button" className="feed-collapse" aria-expanded={soundCloudFollowedListExpanded} onClick={() => setSoundCloudFollowedListExpanded((expanded) => !expanded)}>{soundCloudFollowedListExpanded ? 'Collapse −' : 'Show creators +'}</button></div>{soundCloudFollowedListExpanded && followedSoundCloudCreators.map((creator) => <div className="followed-channel" key={creator.id}><img src={creator.thumbnail} alt="" /><a href={creator.url} target="_blank" rel="noreferrer">{creator.name}</a><button className="channel-library-open" onClick={() => openChannelLibrary({ ...creator, provider: 'soundcloud' })}>View uploads</button><button className="text-button" onClick={() => removeFollowedSoundCloudCreator(creator.id)} aria-label={`Unfollow ${creator.name}`}>Unfollow</button></div>)}</div>}
            </section>
            <section className="local-backup-panel">
              <div><span className="eyebrow">BACK UP YOUR LISTENING</span><h3>Local backup</h3><p>Export your current item and queue, listening history, saved mixes, followed creators, hidden videos, recommendation library and feedback, and search preferences. Import merges with your current data.</p></div>
              <div className="local-backup-actions"><button className="load-more" onClick={exportLocalBackup}>Export backup</button><button className="text-button" onClick={() => backupFileInput.current?.click()}>Import backup</button><input ref={backupFileInput} type="file" accept="application/json,.json" hidden onChange={(event) => importLocalBackup(event.target.files?.[0])} /></div>
              {backupMessage && <p className="backup-status" role="status">{backupMessage}</p>}
            </section>
            {!followedChannels.length && !followedSoundCloudCreators.length && <div className="ready-placeholder"><span className="ready-orbit"><Icon name="follow" size={20} /></span><b>Your personal creator feed starts here</b><span>Add YouTube channels or SoundCloud creators above to see their latest playable uploads.</span></div>}
          </> : activeView === 'for-you' ? <>
            <div className="results-heading recommendation-heading"><div><span className="eyebrow">YOUR LISTENING PROFILE</span><h2>Picked for you <span className="following-count">{recommendations.length}</span></h2><p>Based on your listening, searches, and followed creators. No extra provider searches.</p></div></div>
            <div className="results-area">
              {recommendations.length ? (['youtube', 'soundcloud'] as Provider[]).map((provider) => {
                const picks = recommendations.filter((recommendation) => recommendation.item.provider === provider)
                if (!picks.length) return null
                const reasons = new Map(picks.map(({ item, reason }) => [itemKey(item), reason]))
                return <section className="provider-section recommendation-section" key={provider}>
                  <div className="provider-section-heading"><div className={`provider-icon ${provider}`}><Icon name="music" size={18} /></div><div><h3>{provider === 'youtube' ? 'Recommended videos' : 'Recommended tracks'} <span>{picks.length}</span></h3><p>FROM YOUR LOCAL DISCOVERY LIBRARY</p></div></div>
                  {renderTrackRows(picks.map(({ item }) => item), provider, 0, reasons, true)}
                </section>
              }) : <div className="ready-placeholder"><span className="ready-orbit"><Icon name="spark" size={20} /></span><b>Your recommendations are taking shape</b><span>Play or search for a few tracks, or follow creators. Picks use items already loaded in this app and never make extra searches.</span></div>}
            </div>
          </> : <>
          <div className="results-heading"><div><span className="eyebrow">{creatorFeed ? 'CREATOR RADIO' : 'YOUR NEXT DISCOVERY'}</span><h2>{creatorFeed ? `More from ${creatorFeed.creator}` : searchTerm.trim().length >= 2 ? `${isSuggestionSearch && activeSuggestion ? `For you · ${activeSuggestion.label}` : 'Search results'}${response ? ` · ${count}` : ''}` : 'A little inspiration'}</h2></div>{creatorFeed ? <><div className="creator-actions">{renderCreatorFollowButton({ id: creatorFeed.creatorId, provider: creatorFeed.provider, title: '', creator: creatorFeed.creator, creatorUrl: creatorFeed.creatorUrl, url: '', thumbnail: '' })}</div><button className="text-button creator-back" onClick={closeCreatorFeed}>← Back to search</button></> : searchTerm.trim().length >= 2 && <div className="search-result-actions">{searchedProviders.length > 1 && <div className="filter-tabs"><button className={activeFilter === 'all' ? 'active' : ''} onClick={() => setActiveFilter('all')}>All</button>{searchedProviders.map((provider) => <button key={provider} className={activeFilter === provider ? 'active' : ''} onClick={() => setActiveFilter(provider)}>{provider === 'youtube' ? 'YouTube' : 'SoundCloud'}</button>)}</div>}<button className="search-refresh" onClick={() => { if (!selectedSearchProviders.length) return; setSubmittedSearchProviders(selectedSearchProviders); setActiveFilter('all'); forceSearchRef.current = true; setSearchAttempt((attempt) => attempt + 1) }} disabled={loading || !selectedSearchProviders.length}>Refresh results</button></div>}</div>

          {creatorFeed ? <div className="results-area">
            {creatorFeed.loading && creatorFeed.result.items.length === 0 && <div className="loading-row"><span className="spinner" />Loading creator tracks<span className="loading-dots">...</span></div>}
            {creatorFeed.error && <div className="error-banner"><b>Couldn’t load tracks from this creator.</b><span>{creatorFeed.error}</span></div>}
            {(visibleCreatorItems.length > 0 || creatorFeed.result.nextPageToken || creatorFeed.result.nextHref) && <section className="provider-section"><div className="provider-section-heading"><div className={`provider-icon ${creatorFeed.provider}`}><Icon name="music" size={18} /></div><div><h3>{creatorFeed.provider === 'youtube' ? 'YouTube' : 'SoundCloud'} <span>{visibleCreatorItems.length}</span></h3><p>MORE FROM THIS CREATOR</p></div>{creatorFeed.result.items[0]?.creatorUrl && <a href={creatorFeed.result.items[0].creatorUrl} target="_blank" rel="noreferrer" className="provider-open">OPEN PROFILE <Icon name="arrow" size={13} /></a>}</div>{visibleCreatorItems.length ? renderTrackRows(visibleCreatorItems, creatorFeed.provider) : <div className="provider-message">These items were skipped because they could not be played.</div>}
              {(creatorFeed.result.nextPageToken || creatorFeed.result.nextHref) && <div className="pagination-row">{creatorFeed.error && <span>{creatorFeed.error}</span>}<button className="load-more" onClick={() => void loadNextCreatorPage()} disabled={creatorFeed.loading}>{creatorFeed.loading ? 'Loading…' : 'Load more from this creator'}</button></div>}
            </section>}
            {!creatorFeed.loading && !creatorFeed.error && visibleCreatorItems.length === 0 && !creatorFeed.result.nextPageToken && !creatorFeed.result.nextHref && <div className="provider-message">{creatorFeed.result.items.length ? 'These items were skipped because they could not be played.' : 'No more tracks were found for this creator.'}</div>}
          </div> : searchTerm.trim().length < 2 ? <div className="welcome-card"><div className="welcome-art"><div className="art-disc disc-one"/><div className="art-disc disc-two"/><div className="art-disc disc-three"/><div className="art-sun"/></div><div className="welcome-copy"><span className="eyebrow">SEARCH BOTH PLATFORMS</span><h3>Find something to play.</h3><p>Search YouTube and SoundCloud, then add tracks to your queue.</p><button className="inline-action" disabled={!selectedSearchProviders.length} onClick={() => { setQuery('warm electronic mix'); setSubmittedSearchProviders(selectedSearchProviders); setActiveFilter('all'); setSearchTerm('warm electronic mix'); setSearchAttempt((attempt) => attempt + 1) }}>Try “warm electronic mix” <Icon name="arrow" size={14} /></button></div><div className="welcome-index">01 <span>—</span> 03</div></div> : <div className="results-area">
            {loading && <div className="loading-row"><span className="spinner" />Finding your sound<span className="loading-dots">...</span></div>}
            {searchError && <div className="error-banner"><b>Couldn’t reach the local search service.</b><span>{searchError}</span><small>Check that the app server is running, then try again.</small></div>}
            {!loading && response && searchedProviders.filter((provider) => activeFilter === 'all' || activeFilter === provider).map((provider) => {
              const result = response.providers[provider]
              const items = getVisibleItems(result.items)
              return <section className="provider-section" key={provider}>
                <div className="provider-section-heading"><div className={`provider-icon ${provider}`}><Icon name="music" size={18} /></div><div><h3>{provider === 'youtube' ? 'YouTube' : 'SoundCloud'} <span>{items.length}</span></h3><p>{result.mode === 'demo' ? 'PREVIEW RESULTS · CONNECT API TO SEARCH LIVE' : result.mode === 'error' ? 'PROVIDER UNAVAILABLE' : provider === 'youtube' ? 'VIDEOS & LISTENING SESSIONS' : 'TRACKS FROM THE COMMUNITY'}</p></div><a href={provider === 'youtube' ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` : `https://soundcloud.com/search?q=${encodeURIComponent(query)}`} target="_blank" rel="noreferrer" className="provider-open">OPEN SEARCH <Icon name="arrow" size={13} /></a></div>
                {result.mode === 'error' ? <div className="provider-message">{result.error} <span>{provider === 'youtube' && /quota|usage limit/i.test(result.error ?? '') ? 'See the quota status above.' : /credentials are not loaded/i.test(result.error ?? '') ? '' : 'Try again in a moment.'}</span></div> : items.length ? renderTrackRows(items, provider) : <div className="provider-message">{isSuggestionSearch ? 'No new matches from this suggestion.' : 'No matching results.'} <span>Try a different search.</span></div>}
                {(result.nextPageToken || result.nextHref) && result.mode !== 'error' && <div className="pagination-row">{pageErrors[provider] && <span role="status">{pageErrors[provider]}</span>}<button className="load-more" onClick={() => void loadNextSearchPage(provider)} disabled={pageLoading !== null}>{pageLoading === provider ? 'Loading…' : `Load more ${provider === 'youtube' ? 'YouTube' : 'SoundCloud'} results`}</button></div>}
              </section>
            })}
            {!loading && response && count === 0 && !searchError && searchedProviders.every((provider) => response.providers[provider].mode !== 'error') && <div className="empty-search"><Icon name="music" size={24} /><h3>{isSuggestionSearch ? 'No new matches from this listen' : 'Nothing found this time'}</h3><p>{isSuggestionSearch ? 'Try a different listening cue or a regular search.' : 'Try another artist, title, or mood.'}</p></div>}
            {!response && !loading && !searchError && <div className="ready-placeholder"><span className="ready-orbit"><Icon name="search" size={20} /></span><b>Ready when you are</b><span>Search starts after two characters.</span></div>}
          </div>}
          </>}
          <ProviderCredits />
          <footer className="page-footer"><span>MADE FOR LISTENING</span><span>LOCAL BY DEFAULT <i /> NO ACCOUNT NEEDED</span></footer>
        </section>

        <aside className="queue-panel">
          <div className="queue-top"><div><span className="eyebrow">{partyRole ? `${partyRole.toUpperCase()} · SHARED` : 'YOUR MIX'}</span><h2>The queue <span>{queue.length}</span></h2></div><div className="queue-top-actions"><button className="save-mix-button" onClick={openSaveMix} disabled={!mixItems.length}>Save mix</button><button className="queue-menu" title="Clear queue" aria-label="Clear queue" onClick={() => partyToken ? void sendPartyMutation({ action: 'clear' }) : setQueue([])} disabled={!queue.length}><Icon name="trash" size={17} /></button></div></div>
          {current && <div className="queue-current"><span className="current-thumb"><img src={current.thumbnail} alt="" /><span className="playing-bars"><i/><i/><i/></span></span><span className="queue-current-copy"><small>{partyRole === 'guest' ? 'PLAYING ON HOST' : 'PLAYING NOW'}</small><b>{current.title}</b><em>{current.creator}</em></span><ProviderMark provider={current.provider} /></div>}
          {partyRole === 'guest' && current?.creatorId && <div className="guest-mobile-current-creator"><button type="button" onClick={() => void openCreatorFeed(current)}>More from {current.creator}</button>{renderCreatorFollowButton(current, true)}<button type="button" onClick={() => openItemUploads(current)}>View uploads</button></div>}
          {partyRole === 'guest' && current && <div className="guest-mobile-current-actions"><button type="button" onClick={() => advanceQueue('manual-skip')} disabled={!hasNext}><Icon name="next" size={17} />Skip</button><button type="button" onClick={() => void sendPartyMutation({ action: 'stop' })}><Icon name="close" size={17} />Stop</button></div>}
          <div className="queue-subtitle"><span className="queue-wave"><i/><i/><i/><i/></span><b>UP NEXT</b><span>A little bit of everywhere</span></div>
          {queue.length ? <div className="queue-items">{queue.map((item, index) => <article key={itemKey(item)} className={`queue-item ${dragOverQueue?.key === itemKey(item) ? `drop-${dragOverQueue.position}` : ''} ${draggedQueueKey === itemKey(item) ? 'is-dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); setDragOverQueue({ key: itemKey(item), position: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' }) }} onDrop={(event) => { event.preventDefault(); if (draggedQueueKey) reorderQueueItem(draggedQueueKey, itemKey(item), dragOverQueue?.key === itemKey(item) ? dragOverQueue.position : 'before'); setDraggedQueueKey(null); setDragOverQueue(null) }}>
            <span className="queue-drag-handle" draggable="true" title="Drag to reorder" aria-hidden="true" onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', itemKey(item)); setDraggedQueueKey(itemKey(item)) }} onDragEnd={() => { setDraggedQueueKey(null); setDragOverQueue(null) }}>⠿</span>
            <button className="queue-thumb" type="button" onClick={() => playItem(item)} aria-label={`Play ${item.title}`}><img src={item.thumbnail} alt="" /><span><Icon name="play" size={14}/></span></button>
            <div className="queue-item-copy"><button className="queue-title-button" onClick={() => playItem(item)}>{item.title}</button><span className="queue-creator-row"><span className="queue-creator-button">{item.creator}</span>{item.creatorId && <>{renderCreatorFollowButton(item, true)}<button className="uploads-link" onClick={() => openItemUploads(item)}>View uploads</button></>}<a className="queue-source-link" href={item.url} target="_blank" rel="noreferrer">Open on {item.provider === 'youtube' ? 'YouTube' : 'SoundCloud'}</a></span></div>
            <span className={`queue-item-provider ${item.provider}`}><span className="provider-mark-dot" /></span>
            <div className="queue-controls"><button onClick={() => moveQueueItem(index, -1)} disabled={index === 0} aria-label="Move up">↑</button><button onClick={() => moveQueueItem(index, 1)} disabled={index === queue.length - 1} aria-label="Move down">↓</button><button onClick={() => partyToken ? void sendPartyMutation({ action: 'remove', key: itemKey(item) }) : setQueue((old) => old.filter((entry) => itemKey(entry) !== itemKey(item)))} aria-label="Remove from queue"><Icon name="close" size={14}/></button></div>
          </article>)}</div> : <div className="queue-empty"><div className="queue-empty-art"><span/><span/><span/><span/></div><b>Your queue is empty.</b><p>Add a track from search to start listening.</p><span className="queue-empty-tip"><Icon name="plus" size={13} /> ADD FROM SEARCH</span></div>}
          <section className="saved-mixes" aria-label="Saved mixes">
            <button className="saved-mixes-heading" onClick={() => setSavedMixesOpen((open) => !open)} aria-expanded={savedMixesOpen} aria-controls="saved-mixes-list"><span><b>SAVED MIXES</b><small>{savedMixes.length} saved</small></span><span aria-hidden="true">{savedMixesOpen ? '−' : '+'}</span></button>
            {savedMixesOpen && <div id="saved-mixes-list" className="saved-mixes-list">
              {saveMixOpen && <form className="mix-name-form" onSubmit={saveCurrentMix}><label htmlFor="new-mix-name">Name this mix</label><input id="new-mix-name" value={saveMixName} onChange={(event) => setSaveMixName(event.target.value)} maxLength={60} required autoComplete="off" /><small>Includes the current item first, then everything in Up next.</small><div><button type="button" className="mix-cancel" onClick={() => setSaveMixOpen(false)}>Cancel</button><button type="submit" className="mix-save" disabled={!saveMixName.trim()}>Save mix</button></div></form>}
              {savedMixes.map((mix) => <article className="saved-mix-row" key={mix.id}>
                {editingMixId === mix.id ? <form className="rename-mix-form" onSubmit={renameSavedMix}><input aria-label={`New name for ${mix.name}`} value={editingMixName} onChange={(event) => setEditingMixName(event.target.value)} maxLength={60} required autoFocus /><button type="submit" className="mix-save">Save</button><button type="button" className="mix-cancel" onClick={() => setEditingMixId(null)}>Cancel</button></form> : <><div className="saved-mix-copy"><b title={mix.name}>{mix.name}</b><small>{mix.items.length} {mix.items.length === 1 ? 'item' : 'items'} · {new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(mix.savedAt)}</small></div><div className="saved-mix-actions"><button className="mix-load" onClick={() => loadSavedMix(mix)}>Start mix</button><button className="mix-manage" onClick={() => { setEditingMixId(mix.id); setEditingMixName(mix.name) }} aria-label={`Rename ${mix.name}`} title="Rename">Rename</button><button className="mix-manage remove-mix" onClick={() => setSavedMixes((old) => old.filter((entry) => entry.id !== mix.id))} aria-label={`Delete ${mix.name}`} title="Delete"><Icon name="trash" size={13} /></button></div></>}
              </article>)}
              {!savedMixes.length && !saveMixOpen && <p className="saved-mixes-empty">Saved mixes stay on this device.</p>}
            </div>}
          </section>
          <div className="queue-bottom"><div className="queue-bottom-icon"><Icon name="music" size={16}/></div><span><b>ONE QUEUE, TWO WORLDS</b><small>Different sources, same flow.</small></span><span className="queue-bottom-arrow">↗</span></div>
        </aside>
      </div>
    </main>
  </div>
}
