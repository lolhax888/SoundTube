import type { MediaItem, Provider } from '../types'
import { formatDuration, itemKey } from '../media'
import type { RecommendationFeedback } from '../recommendations'
import { Icon } from './Icons'

type TrackRowsProps = {
  items: MediaItem[]
  provider: Provider
  offset?: number
  recommendationReasons?: Map<string, string>
  recommendationFeedback?: RecommendationFeedback
  onPlay: (item: MediaItem) => void
  onAddToQueue: (item: MediaItem) => void
  onPlayNext: (item: MediaItem) => void
  currentItemKey?: string
  queuedItemKeys?: Set<string>
  onOpenCreator: (item: MediaItem) => void
  onOpenUploads: (item: MediaItem) => void
  renderFollowButton: (item: MediaItem, compact?: boolean) => React.ReactNode
  onToggleRecommendationFeedback?: (item: MediaItem, rating: 'more' | 'less') => void
}

export default function TrackRows({ items, provider, offset = 0, recommendationReasons, recommendationFeedback, onPlay, onAddToQueue, onPlayNext, currentItemKey, queuedItemKeys, onOpenCreator, onOpenUploads, renderFollowButton, onToggleRecommendationFeedback }: TrackRowsProps) {
  return <div className="track-list">{items.map((item, index) => {
    const key = itemKey(item)
    const queueStatus = key === currentItemKey ? 'Playing' : queuedItemKeys?.has(key) ? 'Queued' : null
    return <article className="track-row" key={key}>
    <div className="track-art"><img src={item.thumbnail} alt="" loading="lazy"/><span className="track-index">{String(offset + index + 1).padStart(2, '0')}</span></div>
    <div className="track-detail">
      <button className="track-title" onClick={() => onPlay(item)}>{item.title}</button>
      <span className="track-creator-row">{item.creatorId ? <button className="track-creator creator-link" onClick={() => onOpenCreator(item)} title={`More from ${item.creator}`}>{item.creator}<Icon name="arrow" size={11}/></button> : <span className="track-creator">{item.creator}</span>}{item.creatorId && <>{renderFollowButton(item, true)}<button className="uploads-link" onClick={() => onOpenUploads(item)}>View uploads</button></>}</span>
      {recommendationReasons?.get(itemKey(item)) && <span className="recommendation-reason">{recommendationReasons.get(itemKey(item))}</span>}
      {onToggleRecommendationFeedback && <span className="recommendation-actions"><button className={recommendationFeedback?.[itemKey(item)]?.rating === 'more' ? 'selected' : ''} aria-pressed={recommendationFeedback?.[itemKey(item)]?.rating === 'more'} onClick={() => onToggleRecommendationFeedback(item, 'more')}>More like this</button><button className={recommendationFeedback?.[itemKey(item)]?.rating === 'less' ? 'selected' : ''} aria-pressed={recommendationFeedback?.[itemKey(item)]?.rating === 'less'} onClick={() => onToggleRecommendationFeedback(item, 'less')}>Less like this</button></span>}
      <span className="track-context">{provider === 'youtube' ? 'VIDEO' : 'TRACK'} <i/> {formatDuration(item.durationSec)}{item.publishedAt && <> <i/> {new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(Date.parse(item.publishedAt))}</>} <i/> <a href={item.url} target="_blank" rel="noreferrer">Open on {provider === 'youtube' ? 'YouTube' : 'SoundCloud'}</a></span>
    </div>
    <div className="track-row-actions"><button className="play-next-button" onClick={() => onPlayNext(item)} disabled={key === currentItemKey} aria-label={`Play ${item.title} next`} title={key === currentItemKey ? 'Already playing' : 'Play next'}><Icon name="next" size={14}/><span className="guest-mobile-action-label">Play next</span></button><button className={`add-button${queueStatus ? ' is-queued' : ''}`} onClick={() => onAddToQueue(item)} disabled={Boolean(queueStatus)} aria-label={queueStatus === 'Queued' ? `${item.title} is already in queue` : queueStatus === 'Playing' ? `${item.title} is playing now` : `Add ${item.title} to queue`} title={queueStatus ?? 'Add to queue'}>{queueStatus ? <span aria-hidden="true">✓</span> : <Icon name="plus" size={18}/>}<span className="guest-mobile-action-label">{queueStatus ?? 'Add'}</span></button></div>
  </article>})}</div>
}
