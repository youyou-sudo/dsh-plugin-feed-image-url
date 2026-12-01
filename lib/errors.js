/**
 * Shared error formatting.
 *
 * Errors cross subsystem boundaries (fetch rewrite, upload transport, cache
 * writes) and may be any thrown value, so every log line, event and tool reply
 * funnels them through this one formatter.
 */

/**
 * Render any thrown value as a single-line message.
 * @param {unknown} error
 * @returns {string}
 */
export function messageOf(error) {
  return error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error)
}
