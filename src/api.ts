import type { Auth } from './config.js';
import { CAPABILITIES } from './tools.js';

/**
 * Both calls are best-effort. The RST API base URL ships as a placeholder, so
 * an unreachable host must never be treated as a bad credential — only an
 * explicit 401/403 is.
 */
export type ProbeResult =
  | { result: 'ok' }
  | { result: 'rejected'; status: number }
  | { result: 'unreachable'; error: string };

async function get(auth: Auth, path: string, timeoutMs: number): Promise<Response> {
  return fetch(new URL(path, auth.apiBaseUrl.replace(/\/*$/, '/')), {
    headers: { authorization: `Bearer ${auth.apiKey}`, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function verifyAuth(auth: Auth, timeoutMs = 8000): Promise<ProbeResult> {
  try {
    const r = await get(auth, 'v1/me', timeoutMs);
    if (r.status === 401 || r.status === 403) return { result: 'rejected', status: r.status };
    if (!r.ok) return { result: 'unreachable', error: `HTTP ${r.status}` };
    return { result: 'ok' };
  } catch (e) {
    return { result: 'unreachable', error: e instanceof Error ? e.message : String(e) };
  }
}

export interface Capability {
  value: string;
  name: string;
}

/** Server-advertised capabilities, falling back to the built-in list. */
export async function fetchCapabilities(auth: Auth | null, timeoutMs = 8000): Promise<Capability[]> {
  if (!auth) return CAPABILITIES;
  try {
    const r = await get(auth, 'v1/capabilities', timeoutMs);
    if (!r.ok) return CAPABILITIES;
    const body = (await r.json()) as Capability[] | { capabilities?: Capability[] };
    const list = Array.isArray(body) ? body : body.capabilities;
    const valid = (list ?? []).filter((c) => c && typeof c.value === 'string');
    return valid.length ? valid.map((c) => ({ value: c.value, name: c.name ?? c.value })) : CAPABILITIES;
  } catch {
    return CAPABILITIES;
  }
}
