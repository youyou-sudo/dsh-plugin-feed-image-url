/**
 * Upload coordination: cache lookup, in-flight dedupe, transport fallback.
 *
 * An image is uploaded at most once per SHA-256 while its link is still valid.
 * Transports are attempted in a fixed order (direct route, then the configured
 * proxy); a total failure leaves the request inline and is remembered briefly so
 * the next model step does not pay the timeout again.
 */
import { messageOf } from './errors.js'
import { sha256Hex, uploadImage } from './upload.js'

/**
 * @param {{
 *   current: () => ReturnType<typeof import('./config.js').normalizeConfig>,
 *   cache: ReturnType<typeof import('./cache.js').createCache>,
 *   logger: any,
 *   stats: {uploads:number, cacheHits:number, failures:number, bytesUploaded:number, transportFailures:number},
 *   onEvent: (event: {kind:string, hash?:string, url?:string, ms?:number, detail?:string}) => void,
 * }} options
 */
export function createEgress(options) {
  const { current, cache, logger, stats, onEvent } = options
  const inflight = new Map()
  let preferred

  async function uploadNow(hash, bytes, mediaType, transport, label) {
    const startedAt = Date.now()
    const config = current()
    try {
      const result = await uploadImage({
        bytes,
        mediaType,
        endpoint: config.upload.endpoint,
        ttlHours: config.upload.ttlHours,
        timeoutMs: config.upload.timeoutMs,
        transport,
      })
      const entry = {
        url: result.url,
        uploadHash: result.hash,
        mediaType,
        bytes: bytes.length,
        createdAt: Date.now(),
        ttlHours: result.ttlHours ?? config.upload.ttlHours,
        ...result.expiresAt === undefined ? {} : { expiresAt: result.expiresAt },
      }
      await cache.set(hash, entry)
      stats.uploads += 1
      stats.bytesUploaded += bytes.length
      onEvent({ kind: 'upload', hash, url: result.url, ms: Date.now() - startedAt, detail: `${label}${result.deduped ? ' (server dedupe)' : ''}` })
      return {
        hash,
        url: result.url,
        cached: false,
        service: 'feed',
        expiresAt: result.expiresAt,
        deduped: result.deduped,
      }
    } catch (error) {
      const message = messageOf(error)
      onEvent({ kind: 'upload-failed', hash, ms: Date.now() - startedAt, detail: `${label}: ${message}` })
      throw new Error(`${message} [${label}]`)
    }
  }

  async function runTransports(hash, bytes, mediaType) {
    const config = current()
    const transports = []
    if (config.upload.direct) transports.push({ key: 'direct', transport: { kind: 'direct' }, label: 'direct' })
    if (config.upload.proxy.length > 0) {
      transports.push({ key: 'proxy', transport: { kind: 'proxy', proxy: config.upload.proxy }, label: `proxy ${config.upload.proxy}` })
    }
    const ordered = preferred === undefined
      ? transports
      : [...transports.filter((attempt) => attempt.key === preferred), ...transports.filter((attempt) => attempt.key !== preferred)]
    let lastError
    for (const attempt of ordered) {
      try {
        const result = await uploadNow(hash, bytes, mediaType, attempt.transport, attempt.label)
        preferred = attempt.key
        return result
      } catch (error) {
        stats.transportFailures += 1
        lastError = error
      }
    }
    throw lastError ?? new Error('no upload transport configured')
  }

  return {
    /** Upload one image once and return its public URL. */
    async ensureUploaded({ bytes, mediaType }) {
      const hash = sha256Hex(bytes)
      const cached = await cache.get(hash)
      if (cached !== undefined) {
        stats.cacheHits += 1
        onEvent({ kind: 'cache-hit', hash, url: cached.url })
        return { hash, url: cached.url, cached: true, service: 'feed', expiresAt: cached.expiresAt }
      }
      const failure = await cache.failure(hash)
      if (failure !== undefined) {
        stats.failures += 1
        throw new Error(`cached upload failure for ${hash.slice(0, 8)}: ${failure}`)
      }
      const pending = inflight.get(hash)
      if (pending !== undefined) return pending
      const work = (async () => {
        try {
          return await runTransports(hash, bytes, mediaType)
        } catch (error) {
          const message = messageOf(error)
          stats.failures += 1
          await cache.rememberFailure(hash, message)
          logger.warn(`feed-image-url: upload failed for ${hash.slice(0, 8)}: ${message}`)
          throw error
        }
      })()
      inflight.set(hash, work)
      try {
        return await work
      } finally {
        inflight.delete(hash)
      }
    },
  }
}
