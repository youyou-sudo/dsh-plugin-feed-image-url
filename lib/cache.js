/**
 * Durable SHA-256 -> public URL cache shared by every session of this DSH home.
 *
 * The cache is a derived index, not a source of truth: losing it only costs a
 * re-upload, and the upload service itself deduplicates identical bytes for the
 * same day. Entries carry the `expiresAt` the API returned so an expired link is
 * never handed to the model.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

const SAVE_DEBOUNCE_MS = 250
const EXPIRY_MARGIN_MS = 60 * 1000

function emptyState() {
  return { version: 1, urls: {}, failures: {} }
}

function validEntry(entry) {
  return entry !== null
    && typeof entry === 'object'
    && typeof entry.url === 'string'
    && /^https?:\/\//i.test(entry.url)
}

function limitOf(value, fallback) {
  const candidate = typeof value === 'function' ? value() : value
  return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 ? Math.floor(candidate) : fallback
}

/**
 * Create one cache handle bound to a JSON file.
 *
 * `maxEntries` and `failureTtlMs` may be functions so a live settings write is
 * observed on the next prune instead of requiring a plugin restart.
 * @param {{file:string,maxEntries:number|(()=>number),failureTtlMs:number|(()=>number),logger:any}} options
 */
export function createCache(options) {
  const { file, maxEntries, failureTtlMs, logger } = options
  let state = emptyState()
  let loaded = false
  let loadPromise = null
  let writeChain = Promise.resolve()
  let saveTimer = null
  let disposed = false

  async function loadOnce() {
    if (loaded) return
    if (loadPromise === null) {
      loadPromise = (async () => {
        try {
          const text = await readFile(file, 'utf8')
          const parsed = JSON.parse(text)
          if (parsed !== null && typeof parsed === 'object') {
            state = {
              version: 1,
              urls: parsed.urls !== null && typeof parsed.urls === 'object' && !Array.isArray(parsed.urls) ? parsed.urls : {},
              failures: parsed.failures !== null && typeof parsed.failures === 'object' && !Array.isArray(parsed.failures) ? parsed.failures : {},
            }
          }
        } catch (error) {
          if (error !== null && typeof error === 'object' && error.code !== 'ENOENT') {
            logger.warn(`feed-image-url: ignoring unreadable cache ${file}: ${String(error.message ?? error)}`)
          }
        } finally {
          loaded = true
          prune()
        }
      })()
    }
    await loadPromise
  }

  function prune() {
    const now = Date.now()
    const failureLimit = limitOf(failureTtlMs, 10 * 60 * 1000)
    const entryLimit = limitOf(maxEntries, 5000)
    for (const [key, entry] of Object.entries(state.failures)) {
      if (entry === null || typeof entry !== 'object' || typeof entry.at !== 'number' || now - entry.at > Math.max(failureLimit, 60 * 60 * 1000)) {
        delete state.failures[key]
      }
    }
    for (const [key, entry] of Object.entries(state.urls)) {
      if (!validEntry(entry)) {
        delete state.urls[key]
        continue
      }
      if (typeof entry.expiresAt === 'number' && entry.expiresAt - EXPIRY_MARGIN_MS < now) delete state.urls[key]
    }
    const keys = Object.keys(state.urls)
    if (keys.length <= entryLimit) return
    const evicted = keys
      .map((key) => ({ key, createdAt: typeof state.urls[key].createdAt === 'number' ? state.urls[key].createdAt : 0 }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(entryLimit)
    for (const { key } of evicted) delete state.urls[key]
  }

  function scheduleSave() {
    if (disposed) return
    if (saveTimer !== null) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      void flush()
    }, SAVE_DEBOUNCE_MS)
    if (typeof saveTimer.unref === 'function') saveTimer.unref()
  }

  async function flush() {
    prune()
    const payload = `${JSON.stringify(state)}\n`
    writeChain = writeChain.then(async () => {
      try {
        await mkdir(path.dirname(file), { recursive: true })
        const temp = `${file}.${process.pid}.tmp`
        await writeFile(temp, payload, 'utf8')
        await rename(temp, file)
      } catch (error) {
        logger.warn(`feed-image-url: could not save cache ${file}: ${String(error.message ?? error)}`)
      }
    })
    return writeChain
  }

  return {
    async get(hash) {
      await loadOnce()
      const entry = state.urls[hash]
      if (!validEntry(entry)) return undefined
      if (typeof entry.expiresAt === 'number' && entry.expiresAt - EXPIRY_MARGIN_MS < Date.now()) {
        delete state.urls[hash]
        scheduleSave()
        return undefined
      }
      return entry
    },
    async set(hash, entry) {
      await loadOnce()
      state.urls[hash] = entry
      delete state.failures[hash]
      prune()
      scheduleSave()
    },
    async failure(hash) {
      await loadOnce()
      const entry = state.failures[hash]
      if (entry === null || typeof entry !== 'object' || typeof entry.at !== 'number') return undefined
      if (Date.now() - entry.at > limitOf(failureTtlMs, 10 * 60 * 1000)) {
        delete state.failures[hash]
        scheduleSave()
        return undefined
      }
      return typeof entry.message === 'string' ? entry.message : 'unknown upload failure'
    },
    async rememberFailure(hash, message) {
      await loadOnce()
      state.failures[hash] = { at: Date.now(), message: String(message).slice(0, 500) }
      prune()
      scheduleSave()
    },
    async clearFailures() {
      await loadOnce()
      state.failures = {}
      scheduleSave()
      return flush()
    },
    async stats() {
      await loadOnce()
      return {
        file,
        urls: Object.keys(state.urls).length,
        failures: Object.keys(state.failures).length,
      }
    },
    async dispose() {
      if (saveTimer !== null) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      disposed = true
      await flush()
    },
  }
}
