export type Provider = 'youtube' | 'soundcloud'

export type MediaItem = {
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

export type SearchProviderResult = {
  items: MediaItem[]
  mode: 'live' | 'demo' | 'error'
  error?: string
  nextPageToken?: string
  nextHref?: string
}

export type SearchResponse = {
  query: string
  providers: Record<Provider, SearchProviderResult>
  searchedProviders?: Provider[]
}
