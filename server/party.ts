import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export type PartyItem = {
  id: string
  provider: 'youtube' | 'soundcloud'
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
type StoredPartyState = { current: PartyItem | null; queue: PartyItem[]; hostClientId: string | null; updatedAt: number }
export type PartyState = Omit<StoredPartyState, 'hostClientId'> & { hostConnected: boolean }
export type JoinRequestSummary = { id: string; name: string; requestedAt: number }
export type PartyMutation =
  | { action: 'hydrate'; current: PartyItem | null; queue: PartyItem[] }
  | { action: 'replace'; current: PartyItem | null; queue: PartyItem[] }
  | { action: 'play'; item: PartyItem }
  | { action: 'stop' | 'skip' | 'clear' }
  | { action: 'add' | 'play-next'; item: PartyItem }
  | { action: 'remove'; key: string }
  | { action: 'reorder'; sourceKey: string; targetKey: string; position: 'before' | 'after' }

const statePath = process.env.PARTY_STATE_PATH || path.join(process.cwd(), '.local-party-state.json')
const configuredCode = process.env.PARTY_ACCESS_CODE?.trim().toUpperCase()
if (configuredCode && !/^[A-Z0-9]{12,32}$/.test(configuredCode)) throw new Error('PARTY_ACCESS_CODE must be 12–32 letters or numbers.')
export let partyAccessCode = configuredCode || randomBytes(8).toString('hex').toUpperCase()
let state: StoredPartyState = { current: null, queue: [], hostClientId: null, updatedAt: Date.now() }
let loading: Promise<void> | undefined
let writes = Promise.resolve()
const sessions = new Map<string, { clientId: string; role: 'host' | 'guest'; lastSeen: number }>()
const SESSION_IDLE_MS = 24 * 60 * 60 * 1000
const MAX_SESSIONS = 100
const listeners = new Set<{ role: 'host' | 'guest'; send: (state: PartyState) => void }>()
const joinRequests = new Map<string, { clientId: string; name: string; requestToken: string; requestedAt: number; expiresAt: number; status: 'pending' | 'approved' | 'declined'; guestToken?: string }>()
const JOIN_REQUEST_TTL_MS = 2 * 60 * 1000
const MAX_PENDING_JOIN_REQUESTS = 20
const YOUTUBE_METADATA_TTL = 29 * 24 * 60 * 60 * 1000

function scrubItem(item: PartyItem): PartyItem {
  if (item.provider === 'youtube' && item.fetchedAt === 0 && item.title === 'YouTube video · details need refresh') return item
  if (item.provider !== 'youtube' || typeof item.fetchedAt === 'number'
    && item.fetchedAt >= Date.now() - YOUTUBE_METADATA_TTL && item.fetchedAt <= Date.now()) return item
  return { id: item.id, provider: 'youtube', title: 'YouTube video · details need refresh', creator: 'YouTube', url: `https://www.youtube.com/watch?v=${encodeURIComponent(item.id)}`, thumbnail: '', fetchedAt: 0 }
}
function scrubState() {
  const current = state.current ? scrubItem(state.current) : null
  const queue = state.queue.map(scrubItem)
  const changed = current !== state.current || queue.some((item, index) => item !== state.queue[index])
  if (changed) { state.current = current; state.queue = queue }
  return changed
}

function snapshot(role: 'host' | 'guest' = 'guest'): PartyState & { joinRequests?: JoinRequestSummary[] } {
  const { hostClientId: _privateHostClientId, ...visible } = state
  const result: PartyState & { joinRequests?: JoinRequestSummary[] } = { ...structuredClone(visible), hostConnected: [...listeners].some((listener) => listener.role === 'host') }
  if (role === 'host') result.joinRequests = [...joinRequests].filter(([, request]) => request.status === 'pending' && request.expiresAt > Date.now()).map(([id, request]) => ({ id, name: request.name, requestedAt: request.requestedAt }))
  return result
}
function broadcast() {
  const guestState = snapshot()
  const hostState = snapshot('host')
  for (const listener of listeners) listener.send(listener.role === 'host' ? hostState : guestState)
}

export async function getPartyState() {
  if (!loading) loading = (async () => {
    let savedCode = false
    try {
      const saved = JSON.parse(await readFile(statePath, 'utf8')) as Partial<StoredPartyState> & { accessCode?: string }
      if (Array.isArray(saved.queue)) state.queue = saved.queue
      if (saved.current && typeof saved.current.id === 'string') state.current = saved.current
      // Host ownership belongs to this server session. The queue survives a
      // restart, but the playback PC claims its role again on page load.
      if (typeof saved.updatedAt === 'number') state.updatedAt = saved.updatedAt
      if (!configuredCode && typeof saved.accessCode === 'string' && /^[A-Z0-9]{12,32}$/.test(saved.accessCode)) {
        partyAccessCode = saved.accessCode
        savedCode = true
      }
    } catch { /* A first run starts with an empty party queue. */ }
    const scrubbed = scrubState()
    if ((!configuredCode && !savedCode) || scrubbed) await persist()
  })()
  await loading
  if (scrubState()) { await persist(); broadcast() }
  return snapshot()
}

setInterval(() => {
  if (loading && scrubState()) { void persist().then(broadcast) }
}, 60 * 60 * 1000).unref()
setInterval(() => {
  const now = Date.now()
  let removedPending = false
  for (const [id, request] of joinRequests) {
    if (request.expiresAt <= now) { removedPending ||= request.status === 'pending'; joinRequests.delete(id) }
  }
  if (removedPending) broadcast()
}, 10_000).unref()

export async function joinParty(code: string, clientId: string) {
  await getPartyState()
  if (code.trim().toUpperCase() !== partyAccessCode) throw new Error('That party code is incorrect.')
  if (!/^[A-Za-z0-9-]{8,80}$/.test(clientId)) throw new Error('Invalid device ID.')
  const token = makeSession(clientId, 'guest')
  return { token, role: 'guest' as const, state: snapshot() }
}

export async function claimPartyHost(clientId: string) {
  await getPartyState()
  if (!/^[A-Za-z0-9-]{8,80}$/.test(clientId)) throw new Error('Invalid device ID.')
  if (state.hostClientId !== clientId) {
    state.hostClientId = clientId
    state.updatedAt = Date.now()
    await persist()
    broadcast()
  }
  const token = makeSession(clientId, 'host')
  return { token, role: 'host' as const, code: partyAccessCode, state: snapshot('host') }
}

export async function requestPartyJoin(clientId: string, name: string) {
  await getPartyState()
  if (!/^[A-Za-z0-9-]{8,80}$/.test(clientId)) throw new Error('Invalid device ID.')
  const cleanName = name.trim()
  if (cleanName.length < 2 || cleanName.length > 32 || /[\u0000-\u001f\u007f]/.test(cleanName)) throw new Error('Enter a name between 2 and 32 characters.')
  if (![...listeners].some((listener) => listener.role === 'host')) throw new Error('The host is not online. Ask them to open SoundTube, or enter the party code.')
  const now = Date.now()
  for (const [id, request] of joinRequests) if (request.clientId === clientId && request.status === 'pending') joinRequests.delete(id)
  if ([...joinRequests.values()].filter((request) => request.status === 'pending' && request.expiresAt > now).length >= MAX_PENDING_JOIN_REQUESTS) throw new Error('Too many join requests. Try again shortly.')
  const id = randomUUID()
  const requestToken = randomBytes(24).toString('hex')
  joinRequests.set(id, { clientId, name: cleanName, requestToken, requestedAt: now, expiresAt: now + JOIN_REQUEST_TTL_MS, status: 'pending' })
  broadcast()
  return { requestToken, expiresAt: now + JOIN_REQUEST_TTL_MS }
}

export function getJoinRequestStatus(requestToken: string) {
  const request = [...joinRequests.values()].find((entry) => entry.requestToken === requestToken)
  if (!request || request.expiresAt <= Date.now()) return { status: 'expired' as const }
  if (request.status === 'approved' && request.guestToken) return { status: 'approved' as const, token: request.guestToken, role: 'guest' as const, state: snapshot() }
  return { status: request.status }
}

export function resolveJoinRequest(session: { clientId: string; role: 'host' | 'guest' }, id: string, approve: boolean) {
  if (session.role !== 'host' || session.clientId !== state.hostClientId) throw new Error('Only the host can decide join requests.')
  const request = joinRequests.get(id)
  if (!request || request.status !== 'pending' || request.expiresAt <= Date.now()) throw new Error('This join request has expired.')
  if (approve) request.guestToken = makeSession(request.clientId, 'guest')
  request.status = approve ? 'approved' : 'declined'
  broadcast()
  return { ok: true }
}

export function cancelJoinRequest(requestToken: string) {
  const request = [...joinRequests.values()].find((entry) => entry.requestToken === requestToken)
  if (request && request.status === 'pending') { request.status = 'declined'; broadcast() }
  return { ok: true }
}

export function getPartySession(token: string | undefined) {
  const session = token ? sessions.get(token) : undefined
  if (session && Date.now() - session.lastSeen > SESSION_IDLE_MS) { sessions.delete(token!); return undefined }
  if (session) session.lastSeen = Date.now()
  return session ? { clientId: session.clientId, role: session.role } : undefined
}

function makeSession(clientId: string, role: 'host' | 'guest') {
  const now = Date.now()
  for (const [token, session] of sessions) {
    if ((role === 'host' && session.role === 'host') || (session.clientId === clientId && session.role === role) || now - session.lastSeen > SESSION_IDLE_MS) sessions.delete(token)
  }
  if (sessions.size >= MAX_SESSIONS) throw new Error('Too many connected devices. Try again later.')
  const token = randomUUID()
  sessions.set(token, { clientId, role, lastSeen: now })
  return token
}

export function addPartyListener(role: 'host' | 'guest', send: (state: PartyState) => void) {
  const listener = { role, send }
  listeners.add(listener)
  broadcast()
  return () => { listeners.delete(listener); broadcast() }
}

export async function mutateParty(session: { clientId: string; role: 'host' | 'guest' }, mutation: PartyMutation) {
  await getPartyState()
  if (mutation.action === 'hydrate') {
    if (session.role !== 'host') throw new Error('Only the host can initialize the shared queue.')
    if (state.current || state.queue.length) return snapshot()
    state.current = mutation.current
    state.queue = uniqueItems(mutation.queue, mutation.current)
  } else if (mutation.action === 'replace') {
    state.current = mutation.current
    state.queue = uniqueItems(mutation.queue, mutation.current)
  } else if (mutation.action === 'play') {
    state.current = mutation.item
    state.queue = state.queue.filter((item) => itemKey(item) !== itemKey(mutation.item))
  } else if (mutation.action === 'stop') {
    state.current = null
  } else if (mutation.action === 'skip') {
    state.current = state.queue.shift() ?? null
  } else if (mutation.action === 'clear') {
    state.queue = []
  } else if (mutation.action === 'add' || mutation.action === 'play-next') {
    if (state.current && itemKey(state.current) === itemKey(mutation.item)) return snapshot()
    const existing = state.queue.some((item) => itemKey(item) === itemKey(mutation.item))
    if (!existing && state.queue.length >= 500) throw new Error('The shared queue has reached its 500 item limit.')
    const remaining = state.queue.filter((item) => itemKey(item) !== itemKey(mutation.item))
    state.queue = mutation.action === 'add' ? [...remaining, mutation.item] : [mutation.item, ...remaining]
  } else if (mutation.action === 'remove') {
    state.queue = state.queue.filter((item) => itemKey(item) !== mutation.key)
  } else if (mutation.action === 'reorder') {
    const from = state.queue.findIndex((item) => itemKey(item) === mutation.sourceKey)
    if (from >= 0) {
      const [moved] = state.queue.splice(from, 1)
      const target = state.queue.findIndex((item) => itemKey(item) === mutation.targetKey)
      if (target >= 0) state.queue.splice(target + (mutation.position === 'after' ? 1 : 0), 0, moved)
      else state.queue.splice(Math.min(from, state.queue.length), 0, moved)
    }
  }
  scrubState()
  state.updatedAt = Date.now()
  broadcast()
  await persist()
  return snapshot()
}

function itemKey(item: PartyItem) { return `${item.provider}:${item.id}` }
function uniqueItems(items: PartyItem[], current: PartyItem | null) {
  const seen = new Set(current ? [itemKey(current)] : [])
  return items.filter((item) => {
    const key = itemKey(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
function persist() {
  const saved = JSON.stringify({ ...state, accessCode: partyAccessCode })
  writes = writes.then(async () => {
    await mkdir(path.dirname(statePath), { recursive: true })
    await writeFile(statePath, saved, { encoding: 'utf8', mode: 0o600 })
  }).catch((error: unknown) => { console.error('Could not save party queue:', error) })
  return writes
}
