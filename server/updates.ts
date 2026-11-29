import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(process.env.SOUNDTUBE_INSTALL_ROOT ?? process.cwd())
const updateDir = path.join(root, '.local-updates')
const releaseDir = path.join(updateDir, 'releases')
const activeFile = path.join(updateDir, 'active')
const previousFile = path.join(updateDir, 'previous')
const statusFile = path.join(updateDir, 'status.json')
const maxArchiveBytes = 50 * 1024 * 1024
const latestReleaseUrl = 'https://api.github.com/repos/lolhax888/SoundTube/releases/latest'
const currentPackagePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json')
const versionPattern = /^v(\d+)\.(\d+)\.(\d+)$/

type Release = { tag_name: string; html_url: string; tarball_url: string; body?: string }
type UpdateProgress = { phase: 'idle' | 'downloading' | 'building' | 'restarting' | 'failed'; message: string; targetVersion?: string; updatedAt: number }
let releaseCache: { value: Release | null; error: string; fetchedAt: number } | undefined
let updateInProgress = false

function compareVersions(a: string, b: string) {
  const left = versionPattern.exec(a)
  const right = versionPattern.exec(b)
  if (!left || !right) return 0
  for (let i = 1; i <= 3; i += 1) {
    const difference = Number(left[i]) - Number(right[i])
    if (difference) return difference
  }
  return 0
}

async function currentVersion() {
  const pkg = JSON.parse(await readFile(currentPackagePath, 'utf8')) as { version?: string }
  return `v${pkg.version ?? '0.0.0'}`
}

async function latestRelease(force = false) {
  if (!force && releaseCache && Date.now() - releaseCache.fetchedAt < 60 * 60 * 1000) return releaseCache
  try {
    const response = await fetch(latestReleaseUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SoundTube-Updater' },
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 404) throw new Error('No SoundTube release has been published yet.')
    if (!response.ok) throw new Error(`GitHub returned ${response.status} while checking for updates.`)
    const release = await response.json() as Release
    if (!versionPattern.test(release.tag_name) || !release.html_url.startsWith('https://github.com/lolhax888/SoundTube/releases/')) {
      throw new Error('GitHub returned an unexpected release.')
    }
    releaseCache = { value: release, error: '', fetchedAt: Date.now() }
  } catch (error) {
    releaseCache = { value: null, error: error instanceof Error ? error.message : 'Could not check GitHub for updates.', fetchedAt: Date.now() }
  }
  return releaseCache
}

async function readProgress(): Promise<UpdateProgress> {
  try {
    const value = JSON.parse(await readFile(statusFile, 'utf8')) as UpdateProgress
    if (typeof value.phase === 'string' && typeof value.message === 'string') {
      const rolledBack = await readFile(path.join(updateDir, 'rollback'), 'utf8').catch(() => '')
      if (rolledBack.trim() === 'failed' && value.phase === 'restarting') {
        return { ...value, phase: 'failed', message: 'The new version failed to start. SoundTube restored the previous version.' }
      }
      if (value.phase === 'restarting' && value.targetVersion === await currentVersion()) {
        return { ...value, phase: 'idle', message: `Updated to ${value.targetVersion}.` }
      }
      return value
    }
  } catch { /* No previous update. */ }
  return { phase: 'idle', message: '', updatedAt: 0 }
}

async function writeProgress(phase: UpdateProgress['phase'], message: string, targetVersion?: string) {
  await mkdir(updateDir, { recursive: true, mode: 0o700 })
  const value: UpdateProgress = { phase, message, targetVersion, updatedAt: Date.now() }
  const temporary = path.join(updateDir, `status-${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })
  await rename(temporary, statusFile)
}

export async function getUpdateStatus(force = false) {
  const [version, latest, progress] = await Promise.all([currentVersion(), latestRelease(force), readProgress()])
  const available = Boolean(latest.value && compareVersions(latest.value.tag_name, version) > 0)
  return {
    currentVersion: version,
    latestVersion: latest.value?.tag_name ?? null,
    releaseUrl: latest.value?.html_url ?? null,
    releaseNotes: latest.value?.body?.slice(0, 1200) ?? '',
    available,
    checkError: latest.error,
    launcherReady: process.env.SOUNDTUBE_UPDATER_LAUNCHER === '1',
    progress,
  }
}

async function run(command: string, args: string[], cwd: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` } })
    let tail = ''
    const collect = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-3000) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', reject)
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} failed (exit ${code ?? 'unknown'}): ${tail.trim().slice(-500)}`)))
  })
}

async function downloadRelease(tag: string, destination: string) {
  const url = `https://api.github.com/repos/lolhax888/SoundTube/tarball/${encodeURIComponent(tag)}`
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SoundTube-Updater' },
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok || !response.body) throw new Error(`Could not download the release (GitHub returned ${response.status}).`)
  const file = createWriteStream(destination, { mode: 0o600 })
  let size = 0
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > maxArchiveBytes) throw new Error('The release archive is unexpectedly large.')
      if (!file.write(chunk)) await new Promise<void>((resolve) => file.once('drain', resolve))
    }
    await new Promise<void>((resolve) => file.end(resolve))
  } catch (error) {
    file.destroy()
    throw error
  }
}

async function switchRelease(target: string) {
  const old = await readFile(activeFile, 'utf8').catch(() => '.')
  const previousTemp = path.join(updateDir, `previous-${randomUUID()}.tmp`)
  await writeFile(previousTemp, old.trim(), { mode: 0o600 })
  await rename(previousTemp, previousFile)
  const activeTemp = path.join(updateDir, `active-${randomUUID()}.tmp`)
  await writeFile(activeTemp, path.relative(root, target), { mode: 0o600 })
  await rename(activeTemp, activeFile)
}

async function installRelease(release: Release) {
  const tag = release.tag_name
  const staging = path.join(updateDir, `staging-${randomUUID()}`)
  const archive = path.join(updateDir, `archive-${randomUUID()}.tar.gz`)
  const target = path.join(releaseDir, tag)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  await mkdir(releaseDir, { recursive: true, mode: 0o700 })
  try {
    await writeProgress('downloading', `Downloading ${tag}…`, tag)
    await downloadRelease(tag, archive)
    await run('tar', ['-xzf', archive, '--strip-components=1', '--no-same-owner', '-C', staging], root)
    const pkg = JSON.parse(await readFile(path.join(staging, 'package.json'), 'utf8')) as { name?: string; version?: string }
    if (pkg.name !== 'soundtube' || `v${pkg.version}` !== tag) throw new Error('The release archive version does not match its tag.')
    await writeProgress('building', `Building ${tag}…`, tag)
    const npmBin = process.env.SOUNDTUBE_NPM_BIN ?? 'npm'
    await run(npmBin, ['ci', '--no-audit', '--no-fund'], staging)
    await run(npmBin, ['run', 'build'], staging)
    await rename(staging, target)
    await switchRelease(target)
    await writeProgress('restarting', `Restarting into ${tag}…`, tag)
    setTimeout(() => process.exit(75), 1000).unref()
  } catch (error) {
    await writeProgress('failed', error instanceof Error ? error.message : 'The update failed.', tag).catch((writeError: unknown) => {
      console.error('Could not save update failure:', writeError)
    })
  } finally {
    updateInProgress = false
    await rm(archive, { force: true }).catch(() => undefined)
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function startUpdate() {
  if (process.env.SOUNDTUBE_UPDATER_LAUNCHER !== '1') throw new Error('Start SoundTube with its launcher to enable one-click updates.')
  if (updateInProgress) throw new Error('An update is already running.')
  const status = await getUpdateStatus(true)
  if (!status.available || !status.latestVersion) throw new Error(status.checkError || 'SoundTube is already up to date.')
  const release = (await latestRelease()).value
  if (!release) throw new Error('The release is no longer available.')
  updateInProgress = true
  await rm(path.join(updateDir, 'rollback'), { force: true }).catch(() => undefined)
  void installRelease(release).catch((error: unknown) => {
    updateInProgress = false
    console.error('SoundTube update failed:', error)
  })
  return { ok: true, targetVersion: release.tag_name }
}
