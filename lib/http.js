/**
 * Minimal HTTP(S) request helpers for image upload.
 *
 * Uploads deliberately bypass the global `fetch` this plugin patches for model
 * traffic: a request carrying a multipart body must never be re-examined by the
 * inline-image rewriter, and a self-referential fetch wrapper is the kind of
 * seam that breaks in surprising ways. `node:https` also lets the plugin tunnel
 * through an optional HTTP proxy with CONNECT when the direct route is blocked.
 */
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

function once(fn) {
  let called = false
  return (...args) => {
    if (called) return
    called = true
    fn(...args)
  }
}

function decodeChunked(buffer) {
  const parts = []
  let offset = 0
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd === -1) break
    const size = Number.parseInt(buffer.toString('latin1', offset, lineEnd).split(';')[0].trim(), 16)
    if (!Number.isFinite(size) || size < 0) break
    offset = lineEnd + 2
    if (size === 0) break
    parts.push(buffer.subarray(offset, offset + size))
    offset += size + 2
  }
  return Buffer.concat(parts)
}

/**
 * Parse a raw HTTP/1.1 response captured from a proxy tunnel socket.
 * @param {Buffer} buffer
 * @returns {{status:number,headers:Record<string,string>,body:string}}
 */
export function parseRawResponse(buffer) {
  const split = buffer.indexOf('\r\n\r\n')
  if (split === -1) throw new Error('invalid HTTP response: no header terminator')
  const head = buffer.toString('latin1', 0, split)
  const lines = head.split('\r\n')
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0])
  if (statusMatch === null) throw new Error(`invalid HTTP status line: ${lines[0]}`)
  const status = Number(statusMatch[1])
  const headers = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  const body = buffer.subarray(split + 4)
  const transferEncoding = (headers['transfer-encoding'] ?? '').toLowerCase()
  const contentLength = Number.parseInt(headers['content-length'] ?? '', 10)
  const decoded = transferEncoding.includes('chunked')
    ? decodeChunked(body)
    : Number.isFinite(contentLength) && contentLength >= 0 && contentLength <= body.length
      ? body.subarray(0, contentLength)
      : body
  return { status, headers, body: decoded.toString('utf8') }
}

/**
 * Send one request over a direct TLS connection.
 * @param {string} targetUrl
 * @param {{method?:string,headers?:Record<string,string>,body?:Buffer,timeoutMs?:number}} options
 * @returns {Promise<{status:number,headers:Record<string,string>,body:string}>}
 */
export function directRequest(targetUrl, options = {}) {
  const url = new URL(targetUrl)
  const body = options.body ?? Buffer.alloc(0)
  const headers = { ...options.headers }
  if (body.length > 0) headers['content-length'] = String(body.length)
  const timeoutMs = options.timeoutMs ?? 60000

  return new Promise((resolve, reject) => {
    const done = once((error, value) => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    })
    const timer = setTimeout(() => done(new Error(`upload request timed out after ${timeoutMs}ms`)), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    const secure = url.protocol === 'https:'
    const request = (secure ? https : http).request({
      hostname: url.hostname,
      port: url.port.length > 0 ? Number(url.port) : secure ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: options.method ?? 'POST',
      headers,
      ...secure ? { servername: url.hostname } : {},
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        done(null, {
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
      response.on('error', (error) => done(error))
    })
    request.on('error', (error) => done(error))
    request.end(body)
  })
}

/**
 * Send one request tunnelled through an HTTP proxy with CONNECT.
 * @param {string} targetUrl
 * @param {string} proxyUrl
 * @param {{method?:string,headers?:Record<string,string>,body?:Buffer,timeoutMs?:number}} options
 * @returns {Promise<{status:number,headers:Record<string,string>,body:string}>}
 */
export function proxyRequest(targetUrl, proxyUrl, options = {}) {
  const target = new URL(targetUrl)
  const proxy = new URL(proxyUrl)
  const port = target.port.length > 0 ? Number(target.port) : 443
  const body = options.body ?? Buffer.alloc(0)
  const timeoutMs = options.timeoutMs ?? 60000
  const proxyPort = proxy.port.length > 0 ? Number(proxy.port) : proxy.protocol === 'https:' ? 443 : 80

  const connectHeaders = { host: `${target.hostname}:${port}` }
  if (proxy.username.length > 0) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
    connectHeaders['proxy-authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`
  }

  return new Promise((resolve, reject) => {
    const sockets = []
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const socket of sockets) {
        try { socket.destroy() } catch { /* already closed */ }
      }
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error(`proxy upload request timed out after ${timeoutMs}ms`)), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    const connectOptions = {
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${port}`,
      headers: connectHeaders,
      timeout: timeoutMs,
    }
    const connectRequest = (proxy.protocol === 'https:' ? https : http).request(connectOptions)
    sockets.push(connectRequest)
    connectRequest.on('error', (error) => finish(error))
    connectRequest.on('timeout', () => finish(new Error('proxy CONNECT timed out')))
    connectRequest.on('connect', (response, socket) => {
      sockets.push(socket)
      if (response.statusCode !== 200) {
        finish(new Error(`proxy CONNECT rejected with HTTP ${response.statusCode ?? 0}`))
        return
      }
      const secure = tls.connect({ socket, servername: target.hostname }, () => {
        const requestHeaders = {
          host: target.hostname,
          connection: 'close',
          ...options.headers,
          'content-length': String(body.length),
        }
        const head = [`${options.method ?? 'POST'} ${target.pathname}${target.search} HTTP/1.1`]
        for (const [name, value] of Object.entries(requestHeaders)) head.push(`${name}: ${value}`)
        head.push('', '')
        const chunks = []
        secure.write(Buffer.from(head.join('\r\n'), 'latin1'))
        secure.write(body)
        secure.on('data', (chunk) => chunks.push(chunk))
        secure.on('end', () => {
          try {
            finish(null, parseRawResponse(Buffer.concat(chunks)))
          } catch (error) {
            finish(error)
          }
        })
        secure.on('error', (error) => finish(error))
        secure.on('close', () => {
          if (!settled) {
            try {
              finish(null, parseRawResponse(Buffer.concat(chunks)))
            } catch (error) {
              finish(error)
            }
          }
        })
      })
      sockets.push(secure)
      secure.on('error', (error) => finish(error))
      secure.on('timeout', () => finish(new Error('proxy tunnel timed out')))
    })
    connectRequest.end()
  })
}
