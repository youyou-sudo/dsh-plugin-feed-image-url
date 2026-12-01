/**
 * Check whether the configured model route can download one public image URL.
 *
 * Usage:
 *   node test/probe-model-url.mjs https://filebox.example/a.png
 *
 * Environment:
 *   PROBE_BASE_URL  OpenAI-compatible base URL (default http://127.0.0.1:3425/v1)
 *   PROBE_MODEL     model id (default lityouyou/deepseek-v4.1-flash)
 *   PROBE_API_KEY   bearer token; when unset, MAGPIE_GATEWAY_KEY is read from $DSH_HOME/.env
 *
 * This is a standalone diagnostic, not part of the installed plugin runtime:
 * it proves which URL hosts the model service itself can fetch.
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const imageUrl = process.argv[2]
if (!imageUrl) {
  console.error('usage: node test/probe-model-url.mjs <public-image-url>')
  process.exit(2)
}

function envFileValue(key) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  try {
    const text = readFileSync(path.join(home, '.env'), 'utf8')
    const match = new RegExp(`^${key}=(.+)$`, 'm').exec(text)
    return match?.[1]?.trim()
  } catch {
    return undefined
  }
}

const baseUrl = (process.env.PROBE_BASE_URL ?? 'http://127.0.0.1:3425/v1').replace(/\/+$/, '')
const model = process.env.PROBE_MODEL ?? 'lityouyou/deepseek-v4.1-flash'
const apiKey = process.env.PROBE_API_KEY ?? envFileValue('MAGPIE_GATEWAY_KEY')
if (!apiKey) {
  console.error('missing API key: set PROBE_API_KEY or MAGPIE_GATEWAY_KEY in $DSH_HOME/.env')
  process.exit(2)
}

const startedAt = Date.now()
const response = await fetch(`${baseUrl}/chat/completions`, {
  method: 'POST',
  headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'What is in this image? Answer in one short sentence.' },
        { type: 'image_url', image_url: { url: imageUrl } },
      ],
    }],
    max_tokens: 128,
  }),
  signal: AbortSignal.timeout(120000),
})
const data = await response.json().catch(() => ({}))
console.log(JSON.stringify({
  url: imageUrl,
  status: response.status,
  ms: Date.now() - startedAt,
  reply: data.choices?.[0]?.message?.content ?? null,
  error: data.error ?? null,
}, null, 2))
