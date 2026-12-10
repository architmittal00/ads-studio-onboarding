'use client';
import { useSyncExternalStore } from 'react';

// Text versions of an ad (the same ad said in different ways, sent to Meta together so it can test them). One set of rules for the
// single-ad flow and Bulk Launch: how many there can be, how many the AI writes by default (a per-browser setting), and how one is removed.
export const MAX_VERSIONS = 5;
const FALLBACK = 3;
const KEY = 'fb-dashboard:launch-versions';

const listeners = new Set<() => void>();
const clamp = (n: number) => (Number.isFinite(n) && n >= 1 ? Math.min(MAX_VERSIONS, Math.round(n)) : FALLBACK);

/** How many text versions the AI writes for an ad by default (1 to 5). */
export function getDefaultVersions(): number {
  try { const raw = localStorage.getItem(KEY); return raw ? clamp(Number(raw)) : FALLBACK; } catch { return FALLBACK; }
}
export function setDefaultVersions(n: number) {
  try { localStorage.setItem(KEY, String(clamp(n))); } catch { /* private mode: the choice lasts until the page is closed */ }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) l(); };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(l); window.removeEventListener('storage', onStorage); };
};
export const useDefaultVersions = () => useSyncExternalStore(subscribe, getDefaultVersions, () => FALLBACK);

export interface TextVersion { message: string; headline: string; description: string }

/** Removes version `n` (0 = the first, which lives in the ad's own boxes: the next one takes its place). The last version can't be removed. */
export function withoutVersion<T extends TextVersion>(first: TextVersion, extras: T[], n: number): { first: TextVersion; extras: T[] } {
  if (!extras.length) return { first, extras };
  if (n === 0) { const { message, headline, description } = extras[0]; return { first: { message, headline, description }, extras: extras.slice(1) }; }
  return { first, extras: extras.filter((_, k) => k !== n - 1) };
}
