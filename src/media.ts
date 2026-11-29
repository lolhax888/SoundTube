import type { MediaItem } from './types'

export function itemKey(item: MediaItem) { return `${item.provider}:${item.id}` }

export function formatDuration(seconds?: number) {
  if (!seconds) return '—'
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return `${minutes}:${String(remainder).padStart(2, '0')}`
}
