/** One line of the answer stream of POST /api/chat. The action is checked later, where it is applied. */
export type ChatEvent =
  | { type: 'tool'; name: string; title: string }
  | { type: 'action'; action: unknown }
  | { type: 'text'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

/** Turns one line into an event; null for a blank line, broken JSON or an unknown event. */
function parseLine(line: string): ChatEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let data: unknown
  try {
    data = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const e = data as Record<string, unknown>
  const str = (x: unknown) => (typeof x === 'string' ? x : '')
  switch (e.type) {
    case 'tool':
      return { type: 'tool', name: str(e.name), title: str(e.title) }
    case 'action':
      return { type: 'action', action: e.action }
    case 'text':
      return typeof e.text === 'string' ? { type: 'text', text: e.text } : null
    case 'error':
      return { type: 'error', message: str(e.message) }
    case 'done':
      return { type: 'done' }
    default:
      // A newer server may send events this build does not know; they are skipped.
      return null
  }
}

/**
 * Reads a newline-delimited JSON body and calls onEvent for every event, in
 * order, as the lines arrive. Resolves when the stream ends or after "done";
 * rejects when the connection breaks or the request is aborted.
 */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: ChatEvent) => void): Promise<void> {
  const reader = body.getReader()
  // One decoder for the whole stream: a Cyrillic letter can be split between two chunks.
  const decoder = new TextDecoder()
  let buffer = ''

  /** Returns true after the "done" event. */
  const emit = (line: string) => {
    const event = parseLine(line)
    if (!event) return false
    onEvent(event)
    return event.type === 'done'
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // The last piece may be half a line: it stays in the buffer until its end arrives.
      let end = buffer.indexOf('\n')
      while (end >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (emit(line)) return
        end = buffer.indexOf('\n')
      }
    }
    // A last line without a newline after it still counts.
    emit(buffer + decoder.decode())
  } finally {
    // Frees the connection when reading stops early; after a normal end this does nothing.
    reader.cancel().catch(() => {})
  }
}
