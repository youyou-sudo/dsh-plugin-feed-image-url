import assert from 'node:assert/strict'
import test from 'node:test'
import {
  normalizeMediaType,
  rewriteRequestBody,
  scanAnthropicSources,
  scanImageDataUrls,
} from '../lib/rewrite.js'

const PNG_BASE64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')
const DATA_URL = `data:image/png;base64,${PNG_BASE64}`

test('find the OpenAI Chat Completions image part', () => {
  const body = JSON.stringify({
    model: 'x',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: DATA_URL } }] }],
  })
  const found = scanImageDataUrls(body)
  assert.equal(found.length, 1)
  assert.equal(found[0].mediaType, 'image/png')
  assert.equal(body.slice(found[0].start, found[0].end), DATA_URL)
})

test('find the OpenAI Responses image part', () => {
  const body = JSON.stringify({
    model: 'x',
    input: [{ role: 'user', content: [{ type: 'input_image', image_url: DATA_URL }] }],
  })
  assert.equal(scanImageDataUrls(body).length, 1)
})

test('ignore base64 image data outside an image field', () => {
  const body = JSON.stringify({
    messages: [{ role: 'user', content: [{ type: 'text', text: `look: ${DATA_URL}` }] }],
  })
  assert.equal(scanImageDataUrls(body).length, 0)
})

test('find Anthropic base64 image blocks', () => {
  const body = JSON.stringify({
    messages: [{
      role: 'user',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }],
    }],
  })
  assert.equal(scanAnthropicSources(body).length, 1)
})

test('rewrite an OpenAI image to a URL and keep the JSON valid', async () => {
  const body = JSON.stringify({
    model: 'x',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: DATA_URL } }] }],
  })
  const result = await rewriteRequestBody(body, async () => 'https://filebox.example/a.png')
  assert.equal(result.rewritten, 1)
  const parsed = JSON.parse(result.body)
  assert.equal(parsed.messages[0].content[0].image_url.url, 'https://filebox.example/a.png')
})

test('rewrite an Anthropic block to source.type = url', async () => {
  const body = JSON.stringify({
    messages: [{
      role: 'user',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }],
    }],
  })
  const result = await rewriteRequestBody(body, async () => 'https://filebox.example/a.png')
  assert.equal(result.rewritten, 1)
  const parsed = JSON.parse(result.body)
  assert.deepEqual(parsed.messages[0].content[0].source, { type: 'url', url: 'https://filebox.example/a.png' })
})

test('keep the inline image when the resolver fails or returns nothing', async () => {
  const body = JSON.stringify({
    model: 'x',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: DATA_URL } }] }],
  })
  const kept = await rewriteRequestBody(body, async () => null)
  assert.equal(kept.rewritten, 0)
  assert.equal(kept.body, body)

  const thrown = await rewriteRequestBody(body, async () => {
    throw new Error('network down')
  })
  assert.equal(thrown.rewritten, 0)
  assert.equal(thrown.body, body)
  assert.equal(thrown.errors.length, 1)
})

test('refuse anything that is not an http(s) URL', async () => {
  const body = JSON.stringify({
    model: 'x',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: DATA_URL } }] }],
  })
  const result = await rewriteRequestBody(body, async () => 'javascript:alert(1)')
  assert.equal(result.rewritten, 0)
})

test('normalize jpg and reject non-image types', () => {
  assert.equal(normalizeMediaType('image/jpg'), 'image/jpeg')
  assert.equal(normalizeMediaType('image/png'), 'image/png')
  assert.equal(normalizeMediaType('text/plain'), undefined)
})
