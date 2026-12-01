/**
 * FeedBox `/feed/upload` transport.
 *
 * The endpoint is a multipart/form-data POST with two fields — `file` (JPG, PNG,
 * WebP, GIF or AVIF, at most 20 MB) and `ttl` (3, 12, 24 or 68 hours) — and it
 * answers with a JSON document:
 *
 *   { ok: true, url, key, hash, format, size, width, height,
 *     ttlHours, createdAt, expiresAt, deduped }
 *
 * A failure answers `{ ok: false, error }` with 400 (parameter or corrupt
 * image), 413 (over 20 MB) or 415 (format not supported). The same image
 * uploaded again on the same day returns the earlier URL with `deduped: true`,
 * so this plugin's local hash cache mostly saves the round trip.
 */
import { createHash } from 'node:crypto'
import { directRequest, proxyRequest } from './http.js'

const FILE_EXTENSION = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
}

const HTTP_ERROR_HINT = {
  400: 'parameter or image data rejected',
  413: 'image exceeds 20 MB',
  415: 'image format not supported',
}

/** SHA-256 hex digest of raw image bytes; the plugin's cache key. */
export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Detect a supported image type from magic bytes.
 * @param {Buffer} bytes
 * @returns {string|undefined} the canonical media type.
 */
export function sniffMediaType(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brand = bytes.toString('latin1', 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  return undefined
}

function encodeField(boundary, name, value) {
  return Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8')
}

/**
 * Build one multipart/form-data body for the upload endpoint.
 * @param {Record<string,string>} fields
 * @param {{field:string,filename:string,contentType:string,data:Buffer}} file
 */
export function buildMultipartBody(fields, file) {
  const boundary = `----dshfeed${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`
  const parts = []
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue
    parts.push(encodeField(boundary, name, value))
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`, 'utf8'))
  parts.push(file.data)
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

/**
 * Turn one HTTP response from the upload endpoint into an upload result.
 * @param {number} status
 * @param {string} bodyText
 * @param {string} mediaType - media type of the bytes that were uploaded.
 * @returns {{url:string,hash:string|undefined,format:string|undefined,deduped:boolean,expiresAt:number|undefined,ttlHours:number|undefined,bytes:number|undefined}}
 */
export function parseUploadResponse(status, bodyText, mediaType) {
  let data
  try {
    data = JSON.parse(bodyText)
  } catch {
    data = undefined
  }
  if (data === null || typeof data !== 'object') {
    const hint = HTTP_ERROR_HINT[status]
    const detail = bodyText.trim().slice(0, 200)
    throw new Error(`feed upload rejected (HTTP ${status}${hint === undefined ? '' : `: ${hint}`})${detail.length === 0 ? '' : `: ${detail}`}`)
  }
  if (data.ok !== true) {
    const reason = typeof data.error === 'string' && data.error.length > 0 ? data.error : `HTTP ${status}`
    const hint = HTTP_ERROR_HINT[status]
    throw new Error(`feed upload rejected (${status}${hint === undefined ? '' : ` ${hint}`}): ${reason}`)
  }
  if (typeof data.url !== 'string' || !/^https?:\/\//i.test(data.url)) {
    throw new Error(`feed upload returned ok but no usable url: ${bodyText.trim().slice(0, 200)}`)
  }
  const expiresAt = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN
  return {
    url: data.url,
    hash: typeof data.hash === 'string' ? data.hash : undefined,
    format: typeof data.format === 'string' ? data.format : mediaType.replace('image/', ''),
    deduped: data.deduped === true,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : undefined,
    ttlHours: typeof data.ttlHours === 'number' ? data.ttlHours : undefined,
    bytes: typeof data.size === 'number' ? data.size : undefined,
  }
}

/**
 * Upload one image through a chosen transport.
 * @param {{
 *   bytes:Buffer,
 *   mediaType:string,
 *   endpoint:string,
 *   ttlHours:number,
 *   timeoutMs?:number,
 *   transport:{kind:'direct'}|{kind:'proxy',proxy:string},
 * }} options
 * @returns {Promise<ReturnType<typeof parseUploadResponse>>}
 */
export async function uploadImage(options) {
  const mediaType = options.mediaType
  const extension = FILE_EXTENSION[mediaType]
  if (extension === undefined) throw new Error(`unsupported media type ${mediaType}`)
  const { body, contentType } = buildMultipartBody({ ttl: String(options.ttlHours) }, {
    field: 'file',
    filename: `image${extension}`,
    contentType: mediaType,
    data: options.bytes,
  })
  const headers = {
    'content-type': contentType,
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) dsh-plugin-feed-image-url',
    accept: 'application/json',
  }
  const requestOptions = { method: 'POST', headers, body, timeoutMs: options.timeoutMs ?? 60000 }
  const response = options.transport.kind === 'proxy'
    ? await proxyRequest(options.endpoint, options.transport.proxy, requestOptions)
    : await directRequest(options.endpoint, requestOptions)
  return parseUploadResponse(response.status, response.body, mediaType)
}
