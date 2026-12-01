/**
 * Configuration defaults and normalization for the FeedBox image URL plugin.
 *
 * The bundle's cordis.patch.yml supplies the row config; every field is
 * optional so a user patch can override a single value without restating the
 * document.
 */
import os from 'node:os'
import path from 'node:path'

/** Lifetimes the /feed/upload API accepts, in hours. */
export const TTL_HOURS = [3, 12, 24, 68]

/** Default upload endpoint from the API documentation. */
export const DEFAULT_ENDPOINT = 'https://page1.jerryyang.eu.org/feed/upload'

/** The API's own size limit: 20 MB per image. */
export const API_MAX_BYTES = 20 * 1024 * 1024

/** Media types the DeepSeek image endpoints accept. */
export const SUPPORTED_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value) {
  return isPlainObject(value) ? value : {}
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function positiveNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function text(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback
}

/**
 * Recursively unwrap Schemastery volatile configuration references.
 *
 * The Loader hands `apply` a resolved Config whose `.volatile()` leaves are
 * `{ get() }` references; reading through them at use time is what makes a
 * settings-page write take effect without restarting the plugin.
 * @param {unknown} value - a resolved Config value.
 * @returns {unknown} the same shape with every volatile reference read once.
 */
export function unwrapConfig(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    return unwrapConfig(value.get())
  }
  if (Array.isArray(value)) return value.map(unwrapConfig)
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unwrapConfig(child)]))
  }
  return value
}

/** Default durable cache location. Shared by every session of this DSH home. */
export function defaultCacheFile() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'feed-image-url', 'cache.json')
}

/**
 * Merge the row config with defaults.
 * @param {unknown} raw - the plugin row config from the profile patch.
 * @returns normalized configuration plus the resolved cache file path.
 */
export function normalizeConfig(raw) {
  const source = record(raw)
  const rewrite = record(source.rewrite)
  const upload = record(source.upload)
  const cache = record(source.cache)
  const tool = record(source.tool)

  const endpoint = text(upload.endpoint, DEFAULT_ENDPOINT)
  let parsedEndpoint
  try {
    parsedEndpoint = new URL(endpoint)
  } catch {
    throw new Error(`feed-image-url: upload.endpoint must be an http(s) URL, got ${JSON.stringify(endpoint)}`)
  }
  if (parsedEndpoint.protocol !== 'https:' && parsedEndpoint.protocol !== 'http:') {
    throw new Error(`feed-image-url: upload.endpoint must be an http(s) URL, got ${parsedEndpoint.protocol}`)
  }

  const ttlHours = typeof upload.ttlHours === 'number' ? Math.floor(upload.ttlHours) : 24
  if (!TTL_HOURS.includes(ttlHours)) {
    throw new Error(`feed-image-url: upload.ttlHours must be one of ${TTL_HOURS.join(', ')}, got ${JSON.stringify(upload.ttlHours)}`)
  }

  const proxy = text(upload.proxy, '')
  if (proxy.length > 0) {
    let parsedProxy
    try {
      parsedProxy = new URL(proxy)
    } catch {
      throw new Error(`feed-image-url: upload.proxy must be an http(s) proxy URL, got ${JSON.stringify(proxy)}`)
    }
    if (parsedProxy.protocol !== 'http:' && parsedProxy.protocol !== 'https:') {
      throw new Error(`feed-image-url: upload.proxy supports http(s) proxies only, got ${parsedProxy.protocol}`)
    }
  }

  return {
    enabled: bool(source.enabled, true),
    rewrite: {
      enabled: bool(rewrite.enabled, true),
      maxImageBytes: positiveNumber(rewrite.maxImageBytes, API_MAX_BYTES),
      maxImagesPerBody: positiveNumber(rewrite.maxImagesPerBody, 32),
      timeoutMs: positiveNumber(rewrite.timeoutMs, 90000),
      anthropicSource: bool(rewrite.anthropicSource, true),
    },
    upload: {
      endpoint,
      ttlHours,
      direct: bool(upload.direct, true),
      proxy,
      timeoutMs: positiveNumber(upload.timeoutMs, 60000),
    },
    cache: {
      file: text(cache.file, '') || defaultCacheFile(),
      failureTtlMs: positiveNumber(cache.failureTtlMs, 10 * 60 * 1000),
      maxEntries: positiveNumber(cache.maxEntries, 5000),
    },
    tool: {
      enabled: bool(tool.enabled, true),
    },
  }
}
