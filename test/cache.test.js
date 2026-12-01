import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createCache } from '../lib/cache.js'

const logger = { warn() {}, info() {} }

async function tempCacheFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'feed-image-url-'))
  return path.join(dir, 'cache.json')
}

test('persist an uploaded URL across cache handles', async () => {
  const file = await tempCacheFile()
  const first = createCache({ file, maxEntries: 10, failureTtlMs: 1000, logger })
  await first.set('abc', { url: 'https://filebox.example/a.png', createdAt: Date.now(), expiresAt: Date.now() + 3600_000 })
  const hit = await first.get('abc')
  assert.equal(hit.url, 'https://filebox.example/a.png')
  await first.dispose()

  const second = createCache({ file, maxEntries: 10, failureTtlMs: 1000, logger })
  const persisted = await second.get('abc')
  assert.equal(persisted.url, 'https://filebox.example/a.png')
  await second.dispose()
})

test('ignore an entry whose link already expired', async () => {
  const file = await tempCacheFile()
  await writeFile(file, JSON.stringify({
    version: 1,
    urls: {
      gone: { url: 'https://filebox.example/gone.png', createdAt: 1, expiresAt: Date.now() - 1000 },
      live: { url: 'https://filebox.example/live.png', createdAt: 1, expiresAt: Date.now() + 3600_000 },
    },
    failures: {},
  }), 'utf8')
  const cache = createCache({ file, maxEntries: 10, failureTtlMs: 1000, logger })
  assert.equal(await cache.get('gone'), undefined)
  assert.equal((await cache.get('live')).url, 'https://filebox.example/live.png')
  await cache.dispose()
})

test('remember a failure only for its ttl', async () => {
  const file = await tempCacheFile()
  const cache = createCache({ file, maxEntries: 10, failureTtlMs: 50, logger })
  await cache.rememberFailure('abc', 'timeout')
  assert.equal(await cache.failure('abc'), 'timeout')
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(await cache.failure('abc'), undefined)
  await cache.dispose()
})

test('clear_failures drops remembered failures', async () => {
  const file = await tempCacheFile()
  const cache = createCache({ file, maxEntries: 10, failureTtlMs: 10_000, logger })
  await cache.rememberFailure('abc', 'timeout')
  await cache.clearFailures()
  assert.equal(await cache.failure('abc'), undefined)
  await cache.dispose()
})

test('keep the cache file valid JSON after a set', async () => {
  const file = await tempCacheFile()
  const cache = createCache({ file, maxEntries: 10, failureTtlMs: 1000, logger })
  await cache.set('abc', { url: 'https://filebox.example/a.png', createdAt: Date.now() })
  await cache.dispose()
  const parsed = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(parsed.urls.abc.url, 'https://filebox.example/a.png')
})

test('read the entry cap from a live function', async () => {
  const file = await tempCacheFile()
  let maxEntries = 2
  const cache = createCache({ file, maxEntries: () => maxEntries, failureTtlMs: 1000, logger })
  const future = Date.now() + 3600_000
  await cache.set('a', { url: 'https://filebox.example/a.png', createdAt: 1, expiresAt: future })
  await cache.set('b', { url: 'https://filebox.example/b.png', createdAt: 2, expiresAt: future })
  await cache.set('c', { url: 'https://filebox.example/c.png', createdAt: 3, expiresAt: future })
  assert.equal((await cache.stats()).urls, 2)

  maxEntries = 1
  await cache.set('d', { url: 'https://filebox.example/d.png', createdAt: 4, expiresAt: future })
  assert.equal((await cache.stats()).urls, 1)
  await cache.dispose()
})
