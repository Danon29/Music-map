// Where the API lives, and whether it is there at all.
//
// The site can run in two ways. With the Go server behind it, everything
// works. As plain static files (a static hosting, or the server being down)
// the map answers its own questions from the data shipped in /data, and only
// what truly needs a server is off: the assistant, applications, moderation.
//
// The address of the server comes from config.json next to index.html, so it
// can be changed on a published copy without rebuilding: {"api": ""} means
// "the same address the page came from", {"api": "https://example.org"}
// points the page at a server elsewhere.

let base = ''
let probe: Promise<boolean> | null = null

/** Reads config.json. Called once, before the app starts. A missing file means the defaults. */
export async function loadConfig() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    if (!res.ok) return
    const config: unknown = await res.json()
    const api = (config as { api?: unknown } | null)?.api
    if (typeof api === 'string') base = api.trim().replace(/\/+$/, '')
  } catch {
    // No file, or not JSON: the page talks to its own address.
  }
}

/** The full address of an API path such as "/api/chat". */
export const apiUrl = (path: string) => `${base}${path}`

/**
 * Whether the API answers. Asked once per page load. A static hosting often
 * answers any unknown path with index.html and status 200, so the reply must
 * also be JSON to count.
 */
export function hasServer(): Promise<boolean> {
  probe ??= fetch(apiUrl('/api/countries')).then(
    (res) => res.ok && (res.headers.get('content-type') ?? '').includes('json'),
    () => false,
  )
  return probe
}
