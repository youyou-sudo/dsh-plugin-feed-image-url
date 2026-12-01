/**
 * FeedBox image URL plugin for DeepSeek Harness.
 *
 * Model requests built by the harness carry images as inline base64 data URLs.
 * This plugin intercepts the host process's outgoing `fetch`, uploads each
 * distinct image to the `/feed/upload` API exactly once (keyed by SHA-256,
 * cached on disk until the link expires), and sends the public URL instead of
 * the base64 payload. Failures keep the original inline payload, so a blocked
 * network never breaks a model turn.
 *
 * Configuration is declared as a Schemastery `Config` with `.volatile()`
 * fields, so the DSH Plugins page can edit every option in place. The plugin
 * reads those values live; no `cordis.patch.yml` edit is needed for normal use.
 *
 * @module dsh-plugin-feed-image-url
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import z from '@deepseek-ai/schemastery'
import { createCache } from './lib/cache.js'
import {
  API_MAX_BYTES,
  DEFAULT_ENDPOINT,
  SUPPORTED_MEDIA_TYPES,
  TTL_HOURS,
  normalizeConfig,
  unwrapConfig,
} from './lib/config.js'
import { createEgress } from './lib/egress.js'
import { messageOf } from './lib/errors.js'
import { installFetchPatch } from './lib/fetch-patch.js'
import { sniffMediaType } from './lib/upload.js'

export const name = 'feed-image-url'

export const inject = ['tools']

/**
 * Row configuration. Every user-facing field is volatile, which is what makes
 * it editable on the Plugins page through `configForms` without a restart.
 * `cache.file` stays ordinary: changing the cache location restarts the row.
 */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  rewrite: z.object({
    enabled: z.boolean().default(true).volatile(),
    maxImageBytes: z.natural().default(API_MAX_BYTES).volatile(),
    maxImagesPerBody: z.natural().default(32).volatile(),
    timeoutMs: z.natural().default(90000).volatile(),
    anthropicSource: z.boolean().default(true).volatile(),
  }),
  upload: z.object({
    endpoint: z.string().default(DEFAULT_ENDPOINT).volatile(),
    ttlHours: z.union(TTL_HOURS.map((hours) => z.const(hours))).default(24).volatile(),
    direct: z.boolean().default(true).volatile(),
    proxy: z.string().default('').volatile(),
    timeoutMs: z.natural().default(60000).volatile(),
  }),
  cache: z.object({
    file: z.string().default(''),
    failureTtlMs: z.natural().default(10 * 60 * 1000).volatile(),
    maxEntries: z.natural().default(5000).volatile(),
  }),
  tool: z.object({
    enabled: z.boolean().default(true).volatile(),
  }),
})

const RECENT_LIMIT = 24

async function resolveToolPath(ctx, filePath, exec) {
  if (path.isAbsolute(filePath)) return filePath
  let cwd
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory !== undefined && exec?.agent !== undefined) {
    try {
      cwd = await workingDirectory.ensure(exec.agent, exec.signal)
    } catch {
      cwd = undefined
    }
  }
  cwd = cwd
    ?? exec?.agent?.session?.header?.cwd
    ?? exec?.agent?.session?.cwd
    ?? exec?.agent?.cwd
    ?? process.cwd()
  return path.resolve(cwd, filePath)
}

/**
 * Register the plugin.
 * @param {any} ctx - Cordis plugin context.
 * @param {unknown} rawConfig - resolved row config from the Loader.
 */
export function apply(ctx, rawConfig) {
  const logger = ctx.logger ?? console
  let config = normalizeConfig(unwrapConfig(rawConfig))

  /** Read the row config fresh, keeping the last valid snapshot on a bad write. */
  function current() {
    try {
      config = normalizeConfig(unwrapConfig(rawConfig))
    } catch (error) {
      logger.warn(`feed-image-url: keeping the last valid configuration: ${messageOf(error)}`)
    }
    return config
  }

  const startedAt = Date.now()
  const stats = {
    requestsScanned: 0,
    requestsRewritten: 0,
    imagesRewritten: 0,
    uploads: 0,
    cacheHits: 0,
    failures: 0,
    transportFailures: 0,
    bytesUploaded: 0,
  }
  const recent = []
  function onEvent(event) {
    recent.unshift({ at: Date.now(), ...event })
    if (recent.length > RECENT_LIMIT) recent.length = RECENT_LIMIT
  }

  const cache = createCache({
    file: config.cache.file,
    maxEntries: () => current().cache.maxEntries,
    failureTtlMs: () => current().cache.failureTtlMs,
    logger,
  })
  const egress = createEgress({ current, cache, logger, stats, onEvent })

  async function resolveImage(entry) {
    const active = current()
    if (entry.bytes > active.rewrite.maxImageBytes) {
      onEvent({ kind: 'skip', detail: `image of ${entry.bytes} bytes exceeds rewrite.maxImageBytes` })
      return null
    }
    try {
      const uploaded = await egress.ensureUploaded({ bytes: Buffer.from(entry.base64, 'base64'), mediaType: entry.mediaType })
      return uploaded.url
    } catch (error) {
      onEvent({ kind: 'skip', detail: `upload failed, keeping inline image: ${messageOf(error)}` })
      return null
    }
  }

  let fetchPatch
  async function runAction(action, args, exec) {
    const active = current()
    if (action === 'status') {
      const cacheStats = await cache.stats()
      return {
        ok: true,
        startedAt,
        config: {
          enabled: active.enabled,
          endpoint: active.upload.endpoint,
          ttlHours: active.upload.ttlHours,
          rewrite: active.rewrite.enabled,
          direct: active.upload.direct,
          proxy: active.upload.proxy || null,
          cacheFile: cacheStats.file,
        },
        stats,
        runtime: {
          fetchPatched: typeof fetchPatch?.isInstalled === 'function' && fetchPatch.isInstalled(),
        },
        cache: { urls: cacheStats.urls, failures: cacheStats.failures },
        recent,
      }
    }
    if (action === 'upload') {
      if (typeof args.path !== 'string' || args.path.length === 0) return { ok: false, error: 'action=upload needs a path' }
      const target = await resolveToolPath(ctx, args.path, exec)
      const bytes = await readFile(target)
      const mediaType = sniffMediaType(bytes)
      if (mediaType === undefined) {
        return { ok: false, error: `${target} is not a PNG, JPEG, GIF, WebP or AVIF image` }
      }
      if (bytes.length > active.rewrite.maxImageBytes) {
        return { ok: false, error: `file is ${bytes.length} bytes, above rewrite.maxImageBytes` }
      }
      if (!SUPPORTED_MEDIA_TYPES.includes(mediaType)) {
        return { ok: false, error: `${mediaType} can be uploaded but the DeepSeek image endpoints only accept PNG, JPEG, GIF and WebP` }
      }
      const uploaded = await egress.ensureUploaded({ bytes, mediaType })
      return { ok: true, path: target, mediaType, bytes: bytes.length, ...uploaded }
    }
    if (action === 'clear_failures') {
      await cache.clearFailures()
      return { ok: true, cleared: true }
    }
    return { ok: false, error: `unknown action ${JSON.stringify(action)}` }
  }

  const tool = {
    name: 'feed_image_url',
    description: 'Upload a local image file to the FeedBox /feed/upload service and return its public URL, or report the shared image-URL cache. Identical images (same SHA-256) reuse a still-valid earlier upload instead of uploading again. The same replacement runs automatically for images sent to the model.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'upload', 'clear_failures'],
          description: 'status: cache and rewrite statistics; upload: upload one local image; clear_failures: forget cached upload failures.',
        },
        path: {
          type: 'string',
          description: 'Image file path for action=upload (absolute, or relative to the session workspace).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const result = await runAction(String(args.action ?? ''), args, exec)
      return JSON.stringify(result, null, 2)
    },
  }

  let toolDispose
  /**
   * Bring the tool and fetch patch in line with the current row config.
   * A settings-page write emits `loader/volatile-update`, so enabling or
   * disabling either half happens without restarting the row.
   */
  function reconcile() {
    const active = current()
    const wantTool = active.enabled && active.tool.enabled
    if (wantTool && toolDispose === undefined) {
      toolDispose = ctx.tools.register(tool)
    } else if (!wantTool && toolDispose !== undefined) {
      toolDispose()
      toolDispose = undefined
    }

    const wantPatch = active.enabled && active.rewrite.enabled
    if (wantPatch && fetchPatch === undefined) {
      fetchPatch = installFetchPatch({ current, logger, stats, onEvent, resolveImage })
    } else if (!wantPatch && fetchPatch !== undefined) {
      fetchPatch()
      fetchPatch = undefined
    }
  }

  ctx.effect(() => {
    reconcile()
    const offVolatile = ctx.on('loader/volatile-update', () => {
      reconcile()
      logger.info('feed-image-url: applied configuration change without a restart')
    })
    return () => {
      offVolatile?.()
      if (toolDispose !== undefined) {
        toolDispose()
        toolDispose = undefined
      }
      if (fetchPatch !== undefined) {
        fetchPatch()
        fetchPatch = undefined
      }
      void cache.dispose()
    }
  }, 'feed-image-url: tool and fetch rewrite')

  const active = current()
  if (!active.enabled) {
    logger.info('feed-image-url: disabled by config; enable it on the Plugins page to activate')
    return
  }
  logger.info(`feed-image-url: rewriting inline images to ${active.upload.endpoint} URLs (ttl ${active.upload.ttlHours}h, cache ${config.cache.file})`)
}
