/**
 * Host-process fetch interception.
 *
 * The harness builds model requests through the global `fetch` (the OpenAI SDK
 * captures `globalThis.fetch` per client, and pi-ai builds a client per
 * request). Wrapping that function is the one seam that sees the final JSON
 * wire body with its inline base64 images.
 */
import { messageOf } from './errors.js'
import { maybeRewrite } from './rewrite.js'

/** Remove a stale content-length so fetch recomputes it for the new body. */
function dropContentLength(headers) {
  if (headers === undefined || headers === null) return undefined
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const copy = new Headers(headers)
    copy.delete('content-length')
    return copy
  }
  if (Array.isArray(headers)) {
    return headers.filter((entry) => String(entry?.[0] ?? '').toLowerCase() !== 'content-length')
  }
  if (typeof headers === 'object') {
    const copy = {}
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== 'content-length') copy[key] = value
    }
    return copy
  }
  return headers
}

/**
 * Describe one fetch call this plugin can rewrite.
 * @param {RequestInfo|URL|string} input - fetch input.
 * @param {RequestInit|undefined} init - fetch init.
 * @returns {Promise<{url:string,body:string,rebuild:(body:string)=>any[]}|undefined>}
 */
export async function prepareFetchTarget(input, init) {
  if (init !== undefined && init !== null && typeof init === 'object') {
    const method = typeof init.method === 'string' ? init.method.toUpperCase() : ''
    if (method !== '' && method !== 'POST') return undefined
    const body = init.body
    if (typeof body !== 'string') return undefined
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : typeof input?.url === 'string' ? input.url : ''
    const headers = dropContentLength(init.headers)
    return {
      url,
      body,
      rebuild: (next) => [input, { ...init, body: next, headers }],
    }
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    if (input.method.toUpperCase() !== 'POST') return undefined
    const clone = input.clone()
    const body = await clone.text()
    return {
      url: input.url,
      body,
      rebuild: (next) => [new Request(input, { body: next })],
    }
  }
  return undefined
}

async function withTimeout(promise, timeoutMs) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Install the fetch rewrite.
 * @param {{
 *   current: () => {enabled:boolean, rewrite:{enabled:boolean,maxImagesPerBody:number,anthropicSource:boolean,timeoutMs:number}, upload:{endpoint:string}},
 *   logger: any,
 *   stats: {requestsScanned:number,requestsRewritten:number,imagesRewritten:number},
 *   onEvent: (event:{kind:string,detail?:string})=>void,
 *   resolveImage: (entry:{mediaType:string,base64:string,bytes:number})=>Promise<string|null|undefined>,
 * }} options
 * @returns {(() => void) & { isInstalled: () => boolean }} disposer that unhooks
 *   this wrapper; `isInstalled()` reports whether it still owns `globalThis.fetch`.
 */
export function installFetchPatch(options) {
  const { current, logger, stats, onEvent, resolveImage } = options
  const originalFetch = globalThis.fetch
  if (typeof originalFetch !== 'function') {
    logger.warn('feed-image-url: global fetch is unavailable; model requests cannot be rewritten')
    return () => {}
  }
  let active = true
  const patched = async function feedImageFetch(input, init) {
    const forward = () => originalFetch.call(globalThis, input, init)
    if (!active) return forward()
    let config
    try {
      config = current()
    } catch (error) {
      onEvent({ kind: 'rewrite-error', detail: messageOf(error) })
      return forward()
    }
    if (!config.enabled || !config.rewrite.enabled) return forward()
    let prepared
    try {
      prepared = await prepareFetchTarget(input, init)
    } catch (error) {
      onEvent({ kind: 'rewrite-error', detail: messageOf(error) })
      return forward()
    }
    if (prepared === undefined || !prepared.body.includes('data:image/')) return forward()
    // Never rewrite a request that is itself going to the upload endpoint.
    const uploadOrigin = originOf(config.upload.endpoint)
    if (uploadOrigin !== undefined && prepared.url.startsWith(uploadOrigin)) return forward()
    stats.requestsScanned += 1
    let result
    try {
      result = await withTimeout(
        maybeRewrite(prepared.body, resolveImage, {
          maxImages: config.rewrite.maxImagesPerBody,
          anthropic: config.rewrite.anthropicSource,
        }),
        config.rewrite.timeoutMs,
      )
    } catch (error) {
      onEvent({ kind: 'rewrite-error', detail: messageOf(error) })
      return forward()
    }
    if (result === undefined || !result.changed) {
      if (result !== undefined && result.errors.length > 0) {
        onEvent({ kind: 'rewrite-error', detail: messageOf(result.errors[0]) })
      }
      return forward()
    }
    stats.requestsRewritten += 1
    stats.imagesRewritten += result.rewritten
    onEvent({ kind: 'rewrite', detail: `${result.rewritten}/${result.scanned} inline image(s) replaced with URLs` })
    return originalFetch.call(globalThis, ...prepared.rebuild(result.body))
  }
  globalThis.fetch = patched
  const dispose = () => {
    active = false
    if (globalThis.fetch === patched) globalThis.fetch = originalFetch
  }
  dispose.isInstalled = () => globalThis.fetch === patched
  return dispose
}

/** Origin of an upload endpoint, used to leave upload traffic alone. */
function originOf(endpoint) {
  try {
    return new URL(endpoint).origin
  } catch {
    return undefined
  }
}
