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
 * @module dsh-plugin-feed-image-url
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createCache } from './lib/cache.js'
import { normalizeConfig, SUPPORTED_MEDIA_TYPES } from './lib/config.js'
import { createEgress } from './lib/egress.js'
import { messageOf } from './lib/errors.js'
import { installFetchPatch } from './lib/fetch-patch.js'
import { sniffMediaType } from './lib/upload.js'

export const name = 'feed-image-url'

export const inject = ['tools']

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
 * @param {unknown} rawConfig - row config from the profile patch.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const logger = ctx.logger ?? console
  if (!config.enabled) {
    logger.info('feed-image-url: disabled by config')
    return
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
  const cache = createCache({ ...config.cache, logger })
  const egress = createEgress({ config, cache, logger, stats, onEvent })

  async function resolveImage(entry) {
    if (entry.bytes > config.rewrite.maxImageBytes) {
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
    if (action === 'status') {
      const cacheStats = await cache.stats()
      return {
        ok: true,
        startedAt,
        config: {
          endpoint: config.upload.endpoint,
          ttlHours: config.upload.ttlHours,
          rewrite: config.rewrite.enabled,
          direct: config.upload.direct,
          proxy: config.upload.proxy || null,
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
      if (bytes.length > config.rewrite.maxImageBytes) {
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

  if (config.tool.enabled) {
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
    ctx.effect(() => ctx.tools.register(tool), 'feed-image-url: tool')
  }

  if (config.rewrite.enabled) {
    ctx.effect(() => {
      fetchPatch = installFetchPatch({
        config,
        logger,
        stats,
        onEvent,
        resolveImage,
        uploadEndpoint: config.upload.endpoint,
      })
      return fetchPatch
    }, 'feed-image-url: fetch rewrite')
  }
  ctx.effect(() => () => void cache.dispose(), 'feed-image-url: cache')
  logger.info(`feed-image-url: rewriting inline images to ${config.upload.endpoint} URLs (ttl ${config.upload.ttlHours}h, cache ${config.cache.file})`)
}
