import { useEffect, useRef, useState } from 'react'
import type { MediaItem } from '../types'
import { apiFetch } from '../party'

type YouTubePlayer = {
  destroy: () => void
  loadVideoById: (id: string) => void
  cueVideoById: (id: string) => void
}
type YouTubeApi = { Player: new (host: HTMLElement, options: Record<string, unknown>) => YouTubePlayer; PlayerState: { ENDED: number } }
type SoundCloudWidget = { bind: (event: string, callback: () => void) => void }
type SoundCloudWidgetFactory = ((iframe: HTMLIFrameElement) => SoundCloudWidget) & { Events: { READY: string; FINISH: string; PLAY: string } }
type SoundCloudApi = { Widget: SoundCloudWidgetFactory }

declare global {
  interface Window { YT?: YouTubeApi; onYouTubeIframeAPIReady?: () => void; SC?: SoundCloudApi }
}

type PlayerProps = {
  item: MediaItem
  autoplay: boolean
  partyToken: string
  onEnded: () => void
  onStarted: () => void
  onPlaybackIssue: (message: string, shouldSkip?: boolean, errorCode?: number | 'made-for-kids') => void
}

export default function Player({ item, autoplay, partyToken, onEnded, onStarted, onPlaybackIssue }: PlayerProps) {
  const youtubeHost = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onEnded, onStarted, onPlaybackIssue })
  callbacks.current = { onEnded, onStarted, onPlaybackIssue }
  const [youtubeCheck, setYoutubeCheck] = useState<'checking' | 'allowed' | 'blocked'>('checking')

  useEffect(() => {
    if (item.provider !== 'youtube') return
    const controller = new AbortController()
    setYoutubeCheck('checking')
    void apiFetch(`/api/youtube/playback-check?id=${encodeURIComponent(item.id)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json() as { playable?: boolean; reason?: string; error?: string }
        if (!response.ok) throw new Error(result.error ?? 'Could not verify this YouTube video.')
        if (controller.signal.aborted) return
        if (result.playable === true) { setYoutubeCheck('allowed'); return }
        setYoutubeCheck('blocked')
        if (result.reason === 'made-for-kids') callbacks.current.onPlaybackIssue('This video is marked Made for Kids and cannot be played here.', true, 'made-for-kids')
        else if (result.reason === 'embedding-restricted') callbacks.current.onPlaybackIssue('This video cannot be played in an embedded player. Open it on YouTube instead.', true, 101)
        else callbacks.current.onPlaybackIssue('This YouTube video is unavailable.', true, 100)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setYoutubeCheck('blocked')
        callbacks.current.onPlaybackIssue(error instanceof Error ? error.message : 'Could not verify this YouTube video.')
      })
    return () => controller.abort()
  }, [item.id, item.provider, partyToken])

  useEffect(() => {
    if (item.provider !== 'youtube' || youtubeCheck !== 'allowed' || !youtubeHost.current) return
    let player: YouTubePlayer | undefined
    let cancelled = false
    let ready = false
    let started = false
    const playerHost = youtubeHost.current
    const maybeStart = () => {
      if (!autoplay || !ready || started || !player || document.visibilityState !== 'visible') return
      const bounds = playerHost.getBoundingClientRect()
      const visibleWidth = Math.max(0, Math.min(bounds.right, window.innerWidth) - Math.max(bounds.left, 0))
      const visibleHeight = Math.max(0, Math.min(bounds.bottom, window.innerHeight) - Math.max(bounds.top, 0))
      if (bounds.width > 0 && bounds.height > 0 && visibleWidth * visibleHeight > bounds.width * bounds.height / 2) {
        started = true
        player.loadVideoById(item.id)
      }
    }
    const visibilityObserver = new IntersectionObserver(maybeStart, { threshold: [0, 0.5, 0.51, 1] })
    visibilityObserver.observe(playerHost)
    document.addEventListener('visibilitychange', maybeStart)
    window.addEventListener('resize', maybeStart)
    const loadApi = () => new Promise<void>((resolve) => {
      if (window.YT) return resolve()
      const existing = document.querySelector<HTMLScriptElement>('script[data-youtube-api]')
      if (existing) {
        const prior = window.onYouTubeIframeAPIReady
        window.onYouTubeIframeAPIReady = () => { prior?.(); resolve() }
        return
      }
      const script = document.createElement('script')
      script.src = 'https://www.youtube.com/iframe_api'
      script.dataset.youtubeApi = 'true'
      window.onYouTubeIframeAPIReady = () => resolve()
      document.head.appendChild(script)
    })
    void loadApi().then(() => {
      if (cancelled || !youtubeHost.current || !window.YT) return
      // The YouTube API replaces its target node with an iframe. Keep that
      // node outside React's managed tree so provider changes can unmount cleanly.
      const mountNode = document.createElement('div')
      youtubeHost.current.replaceChildren(mountNode)
      player = new window.YT.Player(mountNode, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: (event: { target: YouTubePlayer }) => {
            player = event.target
            ready = true
            // Cueing and immediately loading the same video can race: the
            // delayed cue can leave the next queued item paused. Autoplay
            // loads directly; restored items are cued for manual playback.
            if (autoplay) maybeStart()
            else event.target.cueVideoById(item.id)
          },
          onStateChange: (event: { data: number }) => {
            if (event.data === 1) callbacks.current.onStarted()
            if (event.data === window.YT?.PlayerState.ENDED) callbacks.current.onEnded()
          },
          onError: (event: { data: number }) => {
            const messages: Record<number, string> = {
              2: 'YouTube rejected this video ID.',
              5: 'YouTube could not play this video in the embedded player.',
              100: 'This video was removed or made private.',
              101: 'This video cannot be played in an embedded player. Open it on YouTube instead.',
              150: 'This video cannot be played in an embedded player. Open it on YouTube instead.',
              153: 'YouTube could not identify the page requesting playback. Check the local app address and try again.',
            }
            callbacks.current.onPlaybackIssue(messages[event.data] ?? `YouTube could not play this video (error ${event.data}).`, event.data !== 153, event.data)
          },
          onAutoplayBlocked: () => callbacks.current.onPlaybackIssue('Autoplay was blocked. Use the YouTube player controls to start playback.'),
        },
      })
    })
    return () => {
      cancelled = true
      visibilityObserver.disconnect()
      document.removeEventListener('visibilitychange', maybeStart)
      window.removeEventListener('resize', maybeStart)
      player?.destroy()
      youtubeHost.current?.replaceChildren()
    }
  }, [item.id, item.provider, autoplay, youtubeCheck])

  useEffect(() => {
    if (item.provider !== 'soundcloud') return
    let cancelled = false
    let iframe: HTMLIFrameElement | null = null
    const bind = () => {
      if (cancelled || !window.SC || !iframe) return
      const widget = window.SC.Widget(iframe)
      widget.bind(window.SC.Widget.Events.READY, () => undefined)
      widget.bind(window.SC.Widget.Events.PLAY, () => callbacks.current.onStarted())
      widget.bind(window.SC.Widget.Events.FINISH, () => callbacks.current.onEnded())
    }
    const existing = document.querySelector<HTMLScriptElement>('script[data-soundcloud-widget]')
    if (!window.SC) {
      if (existing) existing.addEventListener('load', bind, { once: true })
      else {
        const script = document.createElement('script')
        script.src = 'https://w.soundcloud.com/player/api.js'
        script.dataset.soundcloudWidget = 'true'
        script.onload = bind
        document.head.appendChild(script)
      }
    }
    iframe = document.querySelector<HTMLIFrameElement>('#soundcloud-player iframe')
    if (window.SC && iframe) bind()
    return () => { cancelled = true }
  }, [item.id, item.provider])

  if (item.provider === 'youtube') return <div className="youtube-frame" ref={youtubeHost} aria-label={youtubeCheck === 'allowed' ? 'YouTube video player' : 'YouTube playback check'}>{youtubeCheck === 'checking' ? 'Checking YouTube playback…' : youtubeCheck === 'blocked' ? 'YouTube playback unavailable here.' : null}</div>
  const embedUrl = `https://w.soundcloud.com/player/?url=${encodeURIComponent(item.url)}&color=%23b7f16b&auto_play=${autoplay}&hide_related=false&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=false`
  return <div id="soundcloud-player" className="soundcloud-frame">
    <iframe title={`SoundCloud player for ${item.title}`} allow="autoplay" src={embedUrl} />
  </div>
}
