import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

type QuotaState = { day: string; searchCalls: number; searchExhausted: boolean }

const statePath = process.env.YOUTUBE_QUOTA_STATE_PATH || path.join(process.cwd(), '.local-youtube-quota.json')
const configuredLimit = Number(process.env.YOUTUBE_SEARCH_DAILY_LIMIT ?? 100)
if (!Number.isSafeInteger(configuredLimit) || configuredLimit < 1) throw new Error('YOUTUBE_SEARCH_DAILY_LIMIT must be a positive integer.')

const pacificDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
function pacificDay(timestamp: number) {
  const parts = Object.fromEntries(pacificDate.formatToParts(timestamp).map(({ type, value }) => [type, value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}
function nextPacificMidnight(now: number) {
  const today = pacificDay(now)
  let low = now
  let high = now + 30 * 60 * 60 * 1000
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2)
    if (pacificDay(middle) === today) low = middle
    else high = middle
  }
  return high
}

let state: QuotaState = { day: pacificDay(Date.now()), searchCalls: 0, searchExhausted: false }
let loaded: Promise<void> | undefined
let writes = Promise.resolve()

async function load() {
  if (!loaded) loaded = (async () => {
    try {
      const saved = JSON.parse(await readFile(statePath, 'utf8')) as Partial<QuotaState>
      if (saved.day === pacificDay(Date.now()) && Number.isSafeInteger(saved.searchCalls) && saved.searchCalls! >= 0) {
        state = { day: saved.day, searchCalls: saved.searchCalls!, searchExhausted: saved.searchExhausted === true }
      }
    } catch { /* No saved count on first run. */ }
  })()
  await loaded
}
function refreshDay() {
  const today = pacificDay(Date.now())
  if (state.day === today) return false
  state = { day: today, searchCalls: 0, searchExhausted: false }
  return true
}
function persist() {
  const saved = JSON.stringify(state)
  writes = writes.then(() => writeFile(statePath, saved, { encoding: 'utf8', mode: 0o600 })).catch((error: unknown) => {
    console.error('Could not save YouTube search count:', error)
  })
  return writes
}

export async function recordYouTubeSearch() {
  await load()
  refreshDay()
  state.searchCalls += 1
  await persist()
}

export async function markYouTubeSearchExhausted() {
  await load()
  refreshDay()
  state.searchExhausted = true
  await persist()
}

export async function markYouTubeSearchAvailable() {
  await load()
  refreshDay()
  if (!state.searchExhausted) return
  state.searchExhausted = false
  await persist()
}

export async function getYouTubeQuotaStatus() {
  await load()
  if (refreshDay()) await persist()
  const now = Date.now()
  return {
    configured: Boolean(process.env.YOUTUBE_API_KEY),
    searchCallsByApp: state.searchCalls,
    searchDailyLimit: configuredLimit,
    estimatedSearchesLeft: state.searchExhausted ? 0 : Math.max(0, configuredLimit - state.searchCalls),
    searchExhausted: state.searchExhausted,
    resetAt: nextPacificMidnight(now),
  }
}
