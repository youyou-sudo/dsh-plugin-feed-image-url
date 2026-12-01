/**
 * Print the raw model reply (title, status and body) for one public image URL.
 * Diagnostic only; not part of the installed plugin runtime.
 *
 * Usage: node test/probe-raw.mjs <image-url> [model]
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const imageUrl = process.argv[2]
if (!imageUrl) {
  console.error('usage: node test/probe-raw.mjs <image-url> [model]')
  process.exit(2)
}
const model = process.argv[3] ?? 'lityouyou/deepseek-v4.1-flash'
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const apiKey = /^MAGPIE_GATEWAY_KEY=(.+)$/m.exec(readFileSync(path.join(home, '.env'), 'utf8'))?.[1]?.trim()
if (!apiKey) {
  console.error('MAGPIE_GATEWAY_KEY not found in $DSH_HOME/.env')
  process.exit(2)
}

const response = await fetch('http://127.0.0.1:3425/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Describe this image in one short sentence, in Chinese.' },
        { type: 'image_url', image_url: { url: imageUrl } },
      ],
    }],
    max_tokens: 512,
  }),
  signal: AbortSignal.timeout(180000),
})
const body = await response.text()
console.log(`STATUS ${response.status}`)
console.log(body.slice(0, 4000))
