import { DEFAULT_APPEARANCE } from '@mnm/shared-types';
import type { Appearance } from './api';

const BACKEND = (process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const CACHE_MS = 1_000;
let cached: { at: number; value: Appearance } = { at: 0, value: { ...DEFAULT_APPEARANCE, network: null, assets: {} } };

/**
 * Branding for the server-rendered page, so colours and names are right on the
 * first paint. A backend outage keeps the last known value.
 */
export async function loadAppearance(): Promise<Appearance> {
  if (Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const res = await fetch(`${BACKEND}/api/appearance`, { cache: 'no-store', signal: AbortSignal.timeout(2_000) });
    if (res.ok) cached = { at: Date.now(), value: (await res.json()) as Appearance };
  } catch {
    cached = { at: Date.now(), value: cached.value };
  }
  return cached.value;
}
