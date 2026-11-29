import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'

async function freePort() {
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  return port
}

test('built LAN API requires a party session for provider access', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'common-ground-test-'))
  const port = await freePort()
  const child = spawn(process.execPath, ['dist-server/index.js'], {
    cwd: process.cwd(),
    env: { ...process.env, HOST: '0.0.0.0', PORT: String(port), APP_SERVE_STATIC: '1', PARTY_STATE_PATH: path.join(temp, 'party.json'), PARTY_ACCESS_CODE: 'TESTCODE12345678', YOUTUBE_API_KEY: '', SOUNDCLOUD_CLIENT_ID: '', SOUNDCLOUD_CLIENT_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let serverOutput = ''
  child.stdout.on('data', (chunk) => { serverOutput += chunk.toString() })
  child.stderr.on('data', (chunk) => { serverOutput += chunk.toString() })
  const base = `http://127.0.0.1:${port}`
  try {
    let ready = false
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`Server stopped: ${serverOutput}`)
      try { const response = await fetch(`${base}/api/health`); ready = response.ok; if (ready) break }
      catch { /* Wait for the child to start. */ }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(ready, `Server did not start: ${serverOutput}`)

    const denied = await fetch(`${base}/api/search?q=music`)
    assert.equal(denied.status, 401)

    const host = await fetch(`${base}/api/party/host`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ clientId: 'test-host-12345678' }) })
    assert.equal(host.status, 200)
    const { token, code } = await host.json()
    assert.equal(code, 'TESTCODE12345678')
    assert.ok(token)

    const impersonation = await fetch(`${base}/api/party/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code, clientId: 'test-host-12345678' }) })
    assert.equal(impersonation.status, 200)
    const joined = await impersonation.json()
    assert.equal(joined.role, 'guest')
    assert.equal('hostClientId' in joined.state, false)
    const guestHydrate = await fetch(`${base}/api/party/mutate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-party-token': joined.token, Origin: base }, body: JSON.stringify({ action: 'hydrate', current: null, queue: [] }) })
    assert.equal(guestHydrate.status, 400)

    const staleVideo = { id: 'abcdefghijk', provider: 'youtube', title: 'Outdated title', creator: 'Old creator', url: 'https://www.youtube.com/watch?v=abcdefghijk', thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg', fetchedAt: Date.now() - 31 * 24 * 60 * 60 * 1000 }
    const add = await fetch(`${base}/api/party/mutate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-party-token': token, Origin: base }, body: JSON.stringify({ action: 'add', item: staleVideo }) })
    assert.equal(add.status, 200)
    const changed = await add.json()
    assert.equal(changed.queue[0].title, 'YouTube video · details need refresh')
    assert.equal(changed.queue[0].id, staleVideo.id)

    const allowed = await fetch(`${base}/api/search?q=music&providers=youtube`, { headers: { 'x-party-token': token } })
    assert.equal(allowed.status, 200)
    assert.equal((await allowed.json()).providers.youtube.mode, 'demo')

    const foreignOrigin = await fetch(`${base}/api/party/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: JSON.stringify({ code, clientId: 'guest-12345678' }) })
    assert.equal(foreignOrigin.status, 403)

    for (let attempt = 0; attempt < 9; attempt += 1) {
      const wrong = await fetch(`${base}/api/party/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code: 'WRONGCODE1234567', clientId: 'guest-12345678' }) })
      assert.equal(wrong.status, 401)
    }
    const limited = await fetch(`${base}/api/party/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ code, clientId: 'guest-12345678' }) })
    assert.equal(limited.status, 429)
  } finally {
    child.kill('SIGTERM')
    if (child.exitCode === null) await once(child, 'exit')
    await rm(temp, { recursive: true, force: true })
  }
})
