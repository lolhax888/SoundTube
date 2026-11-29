import type { MediaItem } from './types'

const CLIENT_ID_KEY = 'common-ground-public.party-client.v1'
const PARTY_CODE_KEY = 'common-ground-public.party-code.v1'
const PARTY_TOKEN_KEY = 'common-ground-public.party-token.v1'

export function apiFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const token = localStorage.getItem(PARTY_TOKEN_KEY)
  const headers = new Headers(init.headers)
  if (token) headers.set('x-party-token', token)
  return fetch(input, { ...init, headers })
}

export type JoinRequestSummary = { id: string; name: string; requestedAt: number }
export type PartyState = { current: MediaItem | null; queue: MediaItem[]; hostConnected: boolean; updatedAt: number; joinRequests?: JoinRequestSummary[] }
export type PartyRole = 'host' | 'guest'
export type PartyMutation =
  | { action: 'hydrate' | 'replace'; current: MediaItem | null; queue: MediaItem[] }
  | { action: 'play'; item: MediaItem }
  | { action: 'stop' | 'skip' | 'clear' }
  | { action: 'add' | 'play-next'; item: MediaItem }
  | { action: 'remove'; key: string }
  | { action: 'reorder'; sourceKey: string; targetKey: string; position: 'before' | 'after' }

export function savedPartyCode() { return localStorage.getItem(PARTY_CODE_KEY) ?? '' }
function getClientId() {
  let id = localStorage.getItem(CLIENT_ID_KEY)
  if (!id) { id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`; localStorage.setItem(CLIENT_ID_KEY, id) }
  return id
}

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? 'Party request failed.')
  return body
}

export async function joinParty(code: string) {
  const response = await fetch('/api/party/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, clientId: getClientId() }) })
  const result = await readResponse<{ token: string; role: PartyRole; state: PartyState }>(response)
  localStorage.setItem(PARTY_CODE_KEY, code.trim().toUpperCase())
  localStorage.setItem(PARTY_TOKEN_KEY, result.token)
  return result
}

export async function requestPartyJoin(name: string) {
  const response = await fetch('/api/party/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, clientId: getClientId() }) })
  return readResponse<{ requestToken: string; expiresAt: number }>(response)
}

export async function getJoinRequestStatus(requestToken: string) {
  const response = await fetch('/api/party/request/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestToken }) })
  return readResponse<{ status: 'pending' | 'approved' | 'declined' | 'expired'; token?: string; role?: 'guest'; state?: PartyState }>(response)
}

export function savePartySessionToken(token: string) { localStorage.setItem(PARTY_TOKEN_KEY, token) }

export async function cancelJoinRequest(requestToken: string) {
  await fetch('/api/party/request/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestToken }) })
}

export async function resolveJoinRequest(token: string, id: string, approve: boolean) {
  const response = await fetch('/api/party/request/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-party-token': token }, body: JSON.stringify({ id, approve }) })
  return readResponse<{ ok: boolean }>(response)
}

export async function resumeParty() {
  const token = localStorage.getItem(PARTY_TOKEN_KEY)
  if (!token) return null
  const response = await fetch('/api/party/resume', { headers: { 'x-party-token': token } })
  if (!response.ok) return null
  return readResponse<{ token: string; role: 'guest'; state: PartyState }>(response)
}

export async function claimPartyHost() {
  const response = await fetch('/api/party/host', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: getClientId() }) })
  if (response.status === 403 || response.status === 404) return null
  const result = await readResponse<{ token: string; role: 'host'; code: string; state: PartyState }>(response)
  localStorage.setItem(PARTY_TOKEN_KEY, result.token)
  return result
}

export function partyEvents(token: string, onState: (state: PartyState) => void, onError: () => void) {
  const source = new EventSource(`/api/party/events?token=${encodeURIComponent(token)}`)
  source.onmessage = (event) => {
    try { onState(JSON.parse(event.data) as PartyState) } catch { /* Ignore malformed transient events. */ }
  }
  source.onerror = onError
  return () => source.close()
}

export async function mutateParty(token: string, mutation: PartyMutation) {
  const response = await fetch('/api/party/mutate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-party-token': token }, body: JSON.stringify(mutation) })
  return readResponse<PartyState>(response)
}

export async function getParty(token: string) {
  const response = await fetch('/api/party/state', { headers: { 'x-party-token': token } })
  return readResponse<PartyState>(response)
}
