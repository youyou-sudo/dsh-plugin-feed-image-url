/**
 * Upload one local image through this plugin's own transport and print the
 * result. This is a manual end-to-end check of the live API, not part of the
 * installed plugin runtime.
 *
 * Usage:
 *   node test/live-upload.mjs <image-path> [ttlHours]
 *
 * Environment:
 *   FEED_ENDPOINT  override the upload endpoint
 *   FEED_PROXY     optional http proxy URL
 */
import { readFile } from 'node:fs/promises'
import { normalizeConfig } from '../lib/config.js'
import { uploadImage } from '../lib/upload.js'

const filePath = process.argv[2]
if (!filePath) {
  console.error('usage: node test/live-upload.mjs <image-path> [ttlHours]')
  process.exit(2)
}
const ttlHours = process.argv[3] === undefined ? 24 : Number(process.argv[3])
const config = normalizeConfig({
  upload: {
    ttlHours,
    ...process.env.FEED_ENDPOINT === undefined ? {} : { endpoint: process.env.FEED_ENDPOINT },
    ...process.env.FEED_PROXY === undefined ? {} : { proxy: process.env.FEED_PROXY },
  },
})

const bytes = await readFile(filePath)
const startedAt = Date.now()
const transport = config.upload.proxy.length > 0
  ? { kind: 'proxy', proxy: config.upload.proxy }
  : { kind: 'direct' }
const result = await uploadImage({
  bytes,
  mediaType: 'image/png',
  endpoint: config.upload.endpoint,
  ttlHours: config.upload.ttlHours,
  timeoutMs: config.upload.timeoutMs,
  transport,
})
console.log(JSON.stringify({
  path: filePath,
  bytes: bytes.length,
  endpoint: config.upload.endpoint,
  transport,
  ms: Date.now() - startedAt,
  ...result,
}, null, 2))
