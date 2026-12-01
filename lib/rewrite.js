/**
 * Pure request-body rewriting for inline base64 image payloads.
 *
 * The model wire formats this plugin understands:
 * - OpenAI Responses API: `{"type":"input_image","image_url":"data:image/png;base64,..."}`
 * - OpenAI Chat Completions: `{"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}`
 * - Anthropic Messages: `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}`
 *
 * Only data URLs that occupy an image-part field are considered; base64 text
 * carried by other fields (tool output, logs, user text) is left untouched.
 */

const DATA_URL = /data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})/g
const IMAGE_FIELD = /"image_url"\s*:\s*(?:\{\s*"url"\s*:)?"$/
const ANTHROPIC_SOURCE = /"source"\s*:\s*\{\s*"type"\s*:\s*"base64"\s*,\s*"media_type"\s*:\s*"(image\/(?:png|jpeg|gif|webp))"\s*,\s*"data"\s*:\s*"([A-Za-z0-9+/]+={0,2})"\s*\}/g

/** Map a data-URL media subtype to the supported canonical MIME type. */
export function normalizeMediaType(value) {
  switch (String(value).toLowerCase()) {
    case 'image/png': return 'image/png'
    case 'image/jpeg':
    case 'image/jpg': return 'image/jpeg'
    case 'image/gif': return 'image/gif'
    case 'image/webp': return 'image/webp'
    default: return undefined
  }
}

/** Decode one base64 string into bytes. */
export function decodeBase64(base64) {
  return Buffer.from(base64, 'base64')
}

/**
 * True when the data URL at `start` is the value of an image-part field.
 * @param {string} body - raw JSON request text.
 * @param {number} start - index of the leading `data:` of the data URL.
 */
export function isImagePartContext(body, start) {
  const from = Math.max(0, start - 256)
  return IMAGE_FIELD.test(body.slice(from, start))
}

/**
 * Find image-part data URLs in a raw JSON request body.
 * @param {string} body - raw request text.
 * @returns {Array<{start:number,end:number,mediaType:string,base64:string}>}
 */
export function scanImageDataUrls(body) {
  const found = []
  DATA_URL.lastIndex = 0
  let match
  while ((match = DATA_URL.exec(body)) !== null) {
    if (!isImagePartContext(body, match.index)) continue
    const mediaType = normalizeMediaType(match[1])
    if (mediaType === undefined) continue
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      mediaType,
      base64: match[2],
    })
  }
  return found
}

/**
 * Find Anthropic `source.type = base64` image blocks in a raw request body.
 * @param {string} body - raw request text.
 * @returns {Array<{start:number,end:number,mediaType:string,base64:string}>}
 */
export function scanAnthropicSources(body) {
  const found = []
  ANTHROPIC_SOURCE.lastIndex = 0
  let match
  while ((match = ANTHROPIC_SOURCE.exec(body)) !== null) {
    const mediaType = normalizeMediaType(match[1])
    if (mediaType === undefined) continue
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      mediaType,
      base64: match[2],
    })
  }
  return found
}

function applyReplacements(body, replacements) {
  if (replacements.length === 0) return body
  const ordered = [...replacements].sort((a, b) => b.start - a.start)
  let next = body
  for (const replacement of ordered) {
    next = next.slice(0, replacement.start) + replacement.text + next.slice(replacement.end)
  }
  return next
}

function limitEntries(entries, maxImages) {
  if (typeof maxImages !== 'number' || maxImages <= 0) return entries
  return entries.slice(0, maxImages)
}

/**
 * Resolve every occurrence and collect its text substitution.
 *
 * A resolver that returns a falsy or non-http(s) value keeps that occurrence
 * inline; a resolver that throws keeps it inline and records the error.
 *
 * @param {Array<{start:number,end:number,mediaType:string,base64:string}>} entries
 * @param {(entry:{mediaType:string,base64:string,bytes:number}) => Promise<string|null|undefined>} resolve
 * @param {(url:string) => string} replacementText
 * @returns {Promise<{replacements:Array<{start:number,end:number,text:string}>, errors:unknown[], scanned:number}>}
 */
async function resolveOccurrences(entries, resolve, replacementText) {
  const replacements = []
  const errors = []
  for (const entry of entries) {
    const bytes = decodeBase64(entry.base64).length
    try {
      const url = await resolve({ mediaType: entry.mediaType, base64: entry.base64, bytes })
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        replacements.push({ start: entry.start, end: entry.end, text: replacementText(url) })
      }
    } catch (error) {
      errors.push(error)
    }
  }
  return { replacements, errors, scanned: entries.length }
}

/**
 * Rewrite inline image data URLs to replacement URLs.
 *
 * `resolve` runs once per accepted occurrence and may return a URL string, or
 * a falsy value to keep that occurrence inline (fail-open). A rejection keeps
 * the occurrence inline and is reported through `errors`.
 *
 * @param {string} body - raw request text.
 * @param {(entry:{mediaType:string,base64:string,bytes:number}) => Promise<string|null|undefined>} resolve
 * @param {{maxImages?:number, anthropic?:boolean}} [options]
 * @returns {Promise<{body:string, scanned:number, rewritten:number, errors:unknown[]}>}
 */
export async function rewriteRequestBody(body, resolve, options = {}) {
  const maxImages = options.maxImages
  const direct = await resolveOccurrences(
    limitEntries(scanImageDataUrls(body), maxImages),
    resolve,
    (url) => url,
  )
  const anthropic = options.anthropic === false
    ? { replacements: [], errors: [], scanned: 0 }
    : await resolveOccurrences(
      limitEntries(scanAnthropicSources(body), maxImages),
      resolve,
      (url) => `"source":{"type":"url","url":${JSON.stringify(url)}}`,
    )

  const replacements = [...direct.replacements, ...anthropic.replacements]
  return {
    body: applyReplacements(body, replacements),
    scanned: direct.scanned + anthropic.scanned,
    rewritten: replacements.length,
    errors: [...direct.errors, ...anthropic.errors],
  }
}

/**
 * Rewrite one request body without touching `init` when nothing changed.
 * @param {string} body - raw request text.
 * @param {Parameters<typeof rewriteRequestBody>[1]} resolve
 * @param {Parameters<typeof rewriteRequestBody>[2]} [options]
 */
export async function maybeRewrite(body, resolve, options) {
  if (typeof body !== 'string' || !body.includes('data:image/')) {
    return { body, scanned: 0, rewritten: 0, errors: [], changed: false }
  }
  const result = await rewriteRequestBody(body, resolve, options)
  return { ...result, changed: result.rewritten > 0 }
}
