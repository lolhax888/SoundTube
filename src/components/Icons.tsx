import type { ReactNode } from 'react'
import type { Provider } from '../types'

export type IconName = 'search' | 'plus' | 'play' | 'pause' | 'next' | 'music' | 'close' | 'spark' | 'trash' | 'arrow' | 'clock' | 'hidden' | 'follow'

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const }
  const paths: Record<IconName, ReactNode> = {
    search: <><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.3 4.3"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    play: <path d="m9 6 10 6-10 6z" fill="currentColor" stroke="none"/>,
    pause: <><path d="M8 6h3v12H8zM15 6h3v12h-3z" fill="currentColor" stroke="none"/></>,
    next: <><path d="m5 6 9 6-9 6z" fill="currentColor" stroke="none"/><path d="M19 6v12"/></>,
    music: <><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
    spark: <><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/></>,
    trash: <><path d="M4 7h16M10 11v6M14 11v6M6 7l1 14h10l1-14M9 7V4h6v3"/></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    hidden: <><path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5.2 0 9 4.5 10 7-.3.9-1 1.9-2 2.9M6.2 6.2C3.9 7.7 2.4 10 2 12c1 2.5 4.8 7 10 7 1.1 0 2.1-.2 3-.6"/></>,
    follow: <><circle cx="9" cy="8" r="3.5"/><path d="M3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3A4.5 4.5 0 0 1 15 18.5V20M19 8v6M16 11h6"/></>,
  }
  return <svg {...common}>{paths[name]}</svg>
}

export function ProviderMark({ provider }: { provider: Provider }) {
  return <span className={`provider-mark ${provider}`}><span className="provider-mark-dot" />{provider === 'youtube' ? 'YouTube' : 'SoundCloud'}</span>
}

export function ProviderCredits() {
  return <div className="provider-credits" aria-label="Content providers">
    <a href="https://www.youtube.com/" target="_blank" rel="noopener noreferrer" aria-label="Visit YouTube"><img src="/brand/youtube-icon-red.png" alt="YouTube" width="1255" height="1075" /></a>
    <a className="soundcloud-credit" href="https://soundcloud.com/" target="_blank" rel="noopener noreferrer" aria-label="Visit SoundCloud"><img src="/brand/soundcloud-logo-white.png" alt="SoundCloud" width="120" height="15" /></a>
  </div>
}
