import type { MediaItem, Provider, SearchResponse } from './types'

export const DISCOVERY_LIBRARY_TTL = 30 * 24 * 60 * 60 * 1000
export const DISCOVERY_LIBRARY_MAX_ITEMS = 500

export type DiscoveredItem = { item: MediaItem; seenAt: number }
export type RecommendationFeedbackEntry = { item: MediaItem; rating: 'more' | 'less'; ratedAt: number }
export type RecommendationFeedback = Record<string, RecommendationFeedbackEntry>
export type TrackRecommendation = { item: MediaItem; score: number; reason: string }
type PlayedItem = MediaItem & { playedAt: number }

const STYLE_CUES = [
  { name: 'deep house', terms: ['deep house', 'deep-house'] },
  { name: 'drum & bass', terms: ['drum and bass', 'drum & bass', 'dnb', 'jungle'] },
  { name: 'synthwave', terms: ['synthwave', 'synth wave', 'retrowave', 'outrun'] },
  { name: 'hip-hop', terms: ['hip-hop', 'hip hop', 'rap', 'trap'] },
  { name: 'ambient', terms: ['ambient', 'drone', 'soundscape'] },
  { name: 'techno', terms: ['techno', 'minimal'] },
  { name: 'house', terms: ['house', 'garage'] },
  { name: 'trance', terms: ['trance', 'psytrance'] },
  { name: 'dubstep', terms: ['dubstep', 'bass music'] },
  { name: 'lo-fi', terms: ['lo-fi', 'lofi', 'chillhop'] },
  { name: 'jazz', terms: ['jazz', 'bebop', 'swing'] },
  { name: 'indie', terms: ['indie', 'alternative'] },
  { name: 'r&b', terms: ['r&b', 'rnb', 'rhythm and blues'] },
  { name: 'classical', terms: ['classical', 'orchestra', 'symphony'] },
  { name: 'reggae', terms: ['reggae', 'dancehall', 'dub'] },
  { name: 'folk', terms: ['folk', 'bluegrass'] },
  { name: 'metal', terms: ['metal', 'metalcore'] },
  { name: 'rock', terms: ['rock', 'punk', 'grunge'] },
  { name: 'pop', terms: ['pop', 'synth-pop'] },
  { name: 'electronic', terms: ['electronic', 'electronica', 'edm'] },
  { name: 'soul', terms: ['soul', 'funk', 'disco'] },
]

function itemKey(item: MediaItem) { return `${item.provider}:${item.id}` }

export function guessStyles(item: MediaItem) {
  const normalize = (value: string) => ` ${value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
  const text = normalize([item.genre, ...(item.tags ?? []), item.title, item.description].filter(Boolean).join(' '))
  const matches = STYLE_CUES.filter((style) => style.terms.some((term) => text.includes(normalize(term))))
  const specificMatches = matches.filter((style) => style.name !== 'electronic')
  return (specificMatches.length ? specificMatches : matches).map((style) => style.name).slice(0, 2)
}

export function buildTrackRecommendations(input: {
  discoveryLibrary: DiscoveredItem[]
  followingItems: MediaItem[]
  soundCloudFollowingItems: MediaItem[]
  response: SearchResponse | null
  searchedProviders: Provider[]
  creatorFeedItems: MediaItem[]
  history: PlayedItem[]
  followedChannels: Array<{ id: string }>
  followedSoundCloudCreators: Array<{ id: string }>
  knownItemKeys: Set<string>
  hiddenVideoKeys: Set<string>
  unplayableKeys: Set<string>
  recommendationFeedback: RecommendationFeedback
}): TrackRecommendation[] {
  const { discoveryLibrary, followingItems, soundCloudFollowingItems, response, searchedProviders, creatorFeedItems,
    history, followedChannels, followedSoundCloudCreators, knownItemKeys, hiddenVideoKeys, unplayableKeys, recommendationFeedback } = input
  const candidates = new Map<string, DiscoveredItem>()
  const addCandidates = (items: MediaItem[], seenAt = Date.now()) => items.forEach((item) => candidates.set(itemKey(item), { item, seenAt }))
  discoveryLibrary.forEach((entry) => candidates.set(itemKey(entry.item), entry))
  addCandidates(followingItems)
  addCandidates(soundCloudFollowingItems)
  if (response) searchedProviders.forEach((provider) => addCandidates(response.providers[provider].items))
  addCandidates(creatorFeedItems)

  const currentSearchKeys = new Set(response ? searchedProviders.flatMap((provider) => response.providers[provider].items.map(itemKey)) : [])
  const styleWeights = new Map<string, number>()
  const creatorWeights = new Map<string, { creator: string; score: number }>()
  history.slice(0, 30).forEach((item, index) => {
    const weight = 1 / (1 + index * 0.13)
    guessStyles(item).forEach((style) => styleWeights.set(style, (styleWeights.get(style) ?? 0) + weight))
    const creatorKey = item.creatorId ? `${item.provider}:${item.creatorId}` : `${item.provider}:name:${item.creator.trim().toLowerCase()}`
    if (item.creator.trim()) {
      const entry = creatorWeights.get(creatorKey) ?? { creator: item.creator.trim(), score: 0 }
      entry.score += weight
      creatorWeights.set(creatorKey, entry)
    }
  })
  const followedCreatorKeys = new Set([
    ...followedChannels.map((creator) => `youtube:${creator.id}`),
    ...followedSoundCloudCreators.map((creator) => `soundcloud:${creator.id}`),
  ])
  const feedbackSignals = Object.values(recommendationFeedback).sort((a, b) => b.ratedAt - a.ratedAt).slice(0, 100)
  const ranked = [...candidates.values()].flatMap(({ item, seenAt }): TrackRecommendation[] => {
    const key = itemKey(item)
    if (knownItemKeys.has(key) || currentSearchKeys.has(key) || hiddenVideoKeys.has(key) || unplayableKeys.has(key) || recommendationFeedback[key]?.rating === 'less') return []
    const creatorKey = item.creatorId ? `${item.provider}:${item.creatorId}` : `${item.provider}:name:${item.creator.trim().toLowerCase()}`
    const creatorAffinity = creatorWeights.get(creatorKey)
    const matchingStyles = guessStyles(item).map((style) => ({ style, weight: styleWeights.get(style) ?? 0 })).filter((entry) => entry.weight > 0).sort((a, b) => b.weight - a.weight)
    const followed = Boolean(item.creatorId && followedCreatorKeys.has(`${item.provider}:${item.creatorId}`))
    const itemStyles = new Set(guessStyles(item))
    const relatedFeedback = feedbackSignals.flatMap((signal) => {
      const signalCreatorKey = signal.item.creatorId ? `${signal.item.provider}:${signal.item.creatorId}` : `${signal.item.provider}:name:${signal.item.creator.trim().toLowerCase()}`
      const sameCreator = creatorKey === signalCreatorKey
      const sharedStyles = guessStyles(signal.item).filter((style) => itemStyles.has(style))
      if (!sameCreator && !sharedStyles.length) return []
      return [{ signal, sameCreator, sharedStyles }]
    })
    const feedbackScore = relatedFeedback.reduce((total, match) => total + (match.signal.rating === 'more'
      ? (match.sameCreator ? 4 : 0) + match.sharedStyles.length * 2.25
      : (match.sameCreator ? -5 : 0) - match.sharedStyles.length * 3.25), 0)
    const strongestPositive = relatedFeedback.find((match) => match.signal.rating === 'more')
    const strongestNegative = relatedFeedback.find((match) => match.signal.rating === 'less')
    const score = (followed ? 4 : 0) + matchingStyles.reduce((total, entry) => total + entry.weight, 0) + (creatorAffinity?.score ?? 0) * 1.35 + Math.max(0, 0.25 * (1 - (Date.now() - seenAt) / DISCOVERY_LIBRARY_TTL)) + feedbackScore
    const reason = strongestPositive
      ? strongestPositive.sameCreator ? `More like ${strongestPositive.signal.item.creator}` : `You asked for more ${strongestPositive.sharedStyles[0]}`
      : strongestNegative
        ? 'Ranked lower based on your feedback'
        : followed
          ? 'From a creator you follow'
          : matchingStyles.length
            ? `Matches your recent ${matchingStyles[0].style} listens`
            : creatorAffinity
              ? `More from ${creatorAffinity.creator}`
              : 'From your recent searches'
    return [{ item, score, reason }]
  }).sort((a, b) => b.score - a.score)

  const creatorCounts = new Map<string, number>()
  const selected: TrackRecommendation[] = []
  const deferred: TrackRecommendation[] = []
  ranked.forEach((recommendation) => {
    const { item } = recommendation
    const creatorKey = item.creatorId ? `${item.provider}:${item.creatorId}` : `${item.provider}:name:${item.creator.toLowerCase()}`
    const count = creatorCounts.get(creatorKey) ?? 0
    if (count >= 2) { deferred.push(recommendation); return }
    creatorCounts.set(creatorKey, count + 1)
    selected.push(recommendation)
  })
  return [...selected, ...deferred].slice(0, 18)
}
