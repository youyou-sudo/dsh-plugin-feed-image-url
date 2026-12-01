import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMultipartBody, parseUploadResponse, sha256Hex, sniffMediaType } from '../lib/upload.js'

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const JPEG_BYTES = Buffer.from('ffd8ffe000104a464946', 'hex')

test('sniff the supported formats from magic bytes', () => {
  assert.equal(sniffMediaType(PNG_BYTES), 'image/png')
  assert.equal(sniffMediaType(JPEG_BYTES), 'image/jpeg')
  assert.equal(sniffMediaType(Buffer.from('GIF89a', 'latin1')), 'image/gif')
  assert.equal(sniffMediaType(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), 'image/webp')
  assert.equal(sniffMediaType(Buffer.from('0000ftypavif0000', 'latin1')), 'image/avif')
  assert.equal(sniffMediaType(Buffer.from('hello world', 'latin1')), undefined)
})

test('sha256 is stable and content-addressed', () => {
  assert.equal(sha256Hex(PNG_BYTES), sha256Hex(Buffer.from(PNG_BYTES)))
  assert.notEqual(sha256Hex(PNG_BYTES), sha256Hex(JPEG_BYTES))
})

test('build the multipart body the API expects', () => {
  const { body, contentType } = buildMultipartBody({ ttl: '24' }, {
    field: 'file',
    filename: 'image.png',
    contentType: 'image/png',
    data: PNG_BYTES,
  })
  const match = /^multipart\/form-data; boundary=(.+)$/.exec(contentType)
  assert.ok(match, 'content type carries the boundary')
  const boundary = match[1]
  const text = body.toString('latin1')
  assert.ok(text.startsWith(`--${boundary}\r\n`))
  assert.ok(text.includes('name="ttl"\r\n\r\n24\r\n'))
  assert.ok(text.includes('name="file"; filename="image.png"'))
  assert.ok(text.includes('Content-Type: image/png'))
  assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`))
  assert.ok(body.includes(PNG_BYTES), 'the raw image bytes survive verbatim')
})

test('parse a successful upload response', () => {
  const payload = JSON.stringify({
    ok: true,
    url: 'https://filebox.example/2026/12/01/abc.png',
    key: 'secret-key',
    hash: 'abc',
    format: 'png',
    size: 80810,
    width: 1133,
    height: 673,
    ttlHours: 24,
    createdAt: '2026-12-01T09:36:24.671Z',
    expiresAt: '2026-12-02T09:36:24.671Z',
    deduped: false,
  })
  const result = parseUploadResponse(200, payload, 'image/png')
  assert.equal(result.url, 'https://filebox.example/2026/12/01/abc.png')
  assert.equal(result.hash, 'abc')
  assert.equal(result.deduped, false)
  assert.equal(result.ttlHours, 24)
  assert.equal(result.bytes, 80810)
  assert.equal(result.expiresAt, Date.parse('2026-12-02T09:36:24.671Z'))
})

test('parse a deduplicated upload response', () => {
  const result = parseUploadResponse(200, JSON.stringify({
    ok: true,
    url: 'https://filebox.example/a.png',
    hash: 'a',
    ttlHours: 3,
    expiresAt: '2026-12-01T12:00:00.000Z',
    deduped: true,
  }), 'image/png')
  assert.equal(result.deduped, true)
})

test('reject the documented failure responses', () => {
  assert.throws(() => parseUploadResponse(413, JSON.stringify({ ok: false, error: 'too large' }), 'image/png'), /20 MB/)
  assert.throws(() => parseUploadResponse(415, JSON.stringify({ ok: false, error: 'bad format' }), 'image/png'), /format not supported/)
  assert.throws(() => parseUploadResponse(400, JSON.stringify({ ok: false, error: 'broken image' }), 'image/png'), /broken image/)
  assert.throws(() => parseUploadResponse(502, '<html>bad gateway</html>', 'image/png'), /HTTP 502/)
  assert.throws(() => parseUploadResponse(200, JSON.stringify({ ok: true }), 'image/png'), /no usable url/)
})
