import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeConfig, unwrapConfig } from '../lib/config.js'

test('unwrap volatile config references at any depth', () => {
  const read = (value) => ({ get: () => value })
  const raw = {
    enabled: read(true),
    rewrite: { enabled: read(false), maxImageBytes: read(1024) },
    upload: { proxy: read('') },
    list: [read(1), read(2)],
  }
  assert.deepEqual(unwrapConfig(raw), {
    enabled: true,
    rewrite: { enabled: false, maxImageBytes: 1024 },
    upload: { proxy: '' },
    list: [1, 2],
  })
})

test('normalize plain values over defaults', () => {
  const config = normalizeConfig({
    rewrite: { enabled: false, maxImageBytes: 4096 },
    upload: { ttlHours: 3, proxy: 'http://127.0.0.1:7890' },
    tool: { enabled: false },
  })
  assert.equal(config.enabled, true)
  assert.equal(config.rewrite.enabled, false)
  assert.equal(config.rewrite.maxImageBytes, 4096)
  assert.equal(config.rewrite.maxImagesPerBody, 32)
  assert.equal(config.upload.ttlHours, 3)
  assert.equal(config.upload.proxy, 'http://127.0.0.1:7890')
  assert.equal(config.tool.enabled, false)
})

test('reject an unsupported link lifetime', () => {
  assert.throws(() => normalizeConfig({ upload: { ttlHours: 5 } }), /ttlHours must be one of/)
})

test('reject a non-http upload endpoint', () => {
  assert.throws(() => normalizeConfig({ upload: { endpoint: 'ftp://example.com/feed' } }), /must be an http\(s\) URL/)
})
