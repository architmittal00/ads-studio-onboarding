'use client';
import { MAX_VERSIONS, getDefaultVersions, withoutVersion } from './versions';
import { useSyncExternalStore } from 'react';
import type { CopyResult } from './ai-types';
import { apiGet, apiPost, errorText } from './client-api';
import { CTAS } from './constants';
import { adFirstForm } from './form';
import { type Ratio, type UploadedMedia, closestRatio, measure, refuseFile, uploadMedia } from './media-upload';
import { SLOT_NAME, arrangeSizes, type Slot } from './sizes';
import type { AdsetLite, FormState, LaunchResult } from './types';

// The Bulk Launch Ads page keeps its work here, outside the page component, so that moving to another tab keeps every
// upload running and every ad as it was. Each ad account has its own draft. Drafts are also saved in this browser
// (IndexedDB) so a reload brings them back: the files are already in the Meta ad account's library, so only what is
// needed to show and launch them is kept.

export type Copy = { message: string; headline: string; description: string; link: string; cta: string };
export const EMPTY_COPY: Copy = { message: '', headline: '', description: '', link: '', cta: '' };
/** An extra text version: the same ad, a different way of saying it. Sent to Meta together with the first (`copy`). */
export type Version = { message: string; headline: string; description: string };
export { MAX_VERSIONS };

export interface Item {
  id: string;
  fileName: string;
  size: number;
  isVideo: boolean;
  /** The file itself: only in the session that added it (a reload keeps the upload, not the file). */
  file: File | null;
  phase: 'uploading' | 'processing' | 'ready' | 'error';
  progress: number;
  error: string;
  media: UploadedMedia | null;
  ratio: Ratio;
  w: number;
  h: number;
  /** Plays in the preview: only in the session that added the video. */
  localUrl: string;
}

export interface BulkAd {
  id: string;
  name: string;
  /** Feed and everything else */
  main: Item;
  /** An optional vertical 9:16 version for Stories and Reels */
  story: Item | null;
  /** An optional 16:9 version for the right column and search */
  wide?: Item | null;
  copy: Copy;
  /** Text versions 2 and up (the website and button are shared with the first) */
  extras: Version[];
  aiBusy: boolean;
  /** The AI has been asked for this ad's text (automatically, once, so it never overwrites what a person writes later) */
  aiTried: boolean;
  aiNote: string;
  selected: boolean;
  launch: 'idle' | 'launching' | 'done' | 'failed';
  launchNote: string;
  /** Live while launching: ad sets done / to do, and what happened (each note on its own line) */
  launchDone?: number;
  launchTotal?: number;
  launchIssues?: string[];
  launchAdded?: number;
}

export interface Run { active: boolean; total: number; finished: number; adsCreated: number; failedAds: number; label: string; startedAt?: number }

export interface Draft {
  loaded: boolean;
  ads: BulkAd[];
  notes: string[];
  offer: string;
  pageId: string;
  useIg: boolean;
  run: Run | null;
}

interface State { drafts: Record<string, Draft> }

const EMPTY_DRAFT: Draft = { loaded: false, ads: [], notes: [], offer: '', pageId: '', useIg: true, run: null };
let state: State = { drafts: {} };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useDraft = (accountId: string): Draft => useSyncExternalStore(subscribe, () => state.drafts[accountId] ?? EMPTY_DRAFT, () => EMPTY_DRAFT);

function update(acct: string, fn: (d: Draft) => Draft) {
  const cur = state.drafts[acct] ?? EMPTY_DRAFT;
  state = { drafts: { ...state.drafts, [acct]: fn(cur) } };
  emit();
  persistSoon(acct);
}
const mapAd = (acct: string, adId: string, fn: (a: BulkAd) => BulkAd) => update(acct, (d) => ({ ...d, ads: d.ads.map((a) => (a.id === adId ? fn(a) : a)) }));
export const patchAd = (acct: string, adId: string, p: Partial<BulkAd>) => mapAd(acct, adId, (a) => ({ ...a, ...p }));
export const setCopy = (acct: string, adId: string, p: Partial<Copy>) => mapAd(acct, adId, (a) => ({ ...a, copy: { ...a.copy, ...p } }));
export const setExtra = (acct: string, adId: string, i: number, p: Partial<Version>) => mapAd(acct, adId, (a) => ({ ...a, extras: a.extras.map((x, k) => (k === i ? { ...x, ...p } : x)) }));
export const addExtra = (acct: string, adId: string) => mapAd(acct, adId, (a) => (a.extras.length + 1 >= MAX_VERSIONS ? a : { ...a, extras: [...a.extras, { message: '', headline: '', description: '' }] }));
/** Removes text version `n` (0 is the first one, in the ad's own boxes: the next version takes its place). The last version stays. */
export const removeVersion = (acct: string, adId: string, n: number) => mapAd(acct, adId, (a) => {
  const r = withoutVersion(a.copy, a.extras, n);
  return { ...a, copy: { ...a.copy, ...r.first }, extras: r.extras };
});
export const patchDraft = (acct: string, p: Partial<Draft>) => update(acct, (d) => ({ ...d, ...p }));
function patchItem(acct: string, itemId: string, p: Partial<Item>) {
  update(acct, (d) => ({ ...d, ads: d.ads.map((a) => (a.main.id === itemId ? { ...a, main: { ...a.main, ...p } } : a.story?.id === itemId ? { ...a, story: { ...a.story, ...p } } : a.wide?.id === itemId ? { ...a, wide: { ...a.wide, ...p } } : a)) }));
}
const findItem = (acct: string, itemId: string): Item | null => {
  for (const a of state.drafts[acct]?.ads ?? []) { if (a.main.id === itemId) return a.main; if (a.story?.id === itemId) return a.story; if (a.wide?.id === itemId) return a.wide; }
  return null;
};

// ── Saving in this browser ──
const DB = 'bulk-launch-ads';
function openDb(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('drafts');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
}
async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((res) => {
    try {
      const req = fn(db.transaction('drafts', mode).objectStore('drafts'));
      req.onsuccess = () => { res(req.result); db.close(); };
      req.onerror = () => { res(undefined); db.close(); };
    } catch { res(undefined); db.close(); }
  });
}

type Saved = Pick<Draft, 'notes' | 'offer' | 'pageId' | 'useIg'> & { ads: BulkAd[]; savedAt: number };
const timers = new Map<string, ReturnType<typeof setTimeout>>();
function persistSoon(acct: string) {
  if (typeof indexedDB === 'undefined') return;
  clearTimeout(timers.get(acct));
  timers.set(acct, setTimeout(() => {
    const d = state.drafts[acct];
    if (!d?.loaded) return;
    const keep = d.ads.filter((a) => a.launch !== 'done').map((a) => ({ ...a, selected: a.selected, aiBusy: false, aiTried: a.aiBusy ? false : a.aiTried, launch: 'idle' as const, launchNote: '', main: strip(a.main), story: a.story ? strip(a.story) : null, wide: a.wide ? strip(a.wide) : null }));
    const saved: Saved = { ads: keep, notes: [], offer: d.offer, pageId: d.pageId, useIg: d.useIg, savedAt: Date.now() };
    void (keep.length || d.pageId ? idb('readwrite', (s) => s.put(saved, acct)) : idb('readwrite', (s) => s.delete(acct)));
  }, 600));
}
// What is kept of a file: not the file or its local video link, and an unfinished upload becomes a retry.
const strip = (i: Item): Item => (i.phase === 'uploading' ? { ...i, file: null, localUrl: '', phase: 'error', error: 'This upload was interrupted. Remove it and add the file again.', progress: 0 } : { ...i, file: null, localUrl: '' });

/** Makes the draft of an ad account available: this session's, or the one saved in the browser. */
export async function loadDraft(acct: string) {
  if (state.drafts[acct]?.loaded) return;
  update(acct, (d) => d);
  const saved = (await idb<Saved>('readonly', (s) => s.get(acct))) as Saved | undefined;
  update(acct, (d) => {
    if (d.loaded) return d;
    const fresh = d.ads.map((a) => a.id);
    const restored = (saved?.ads || []).filter((a) => !fresh.includes(a.id)).map((a) => ({ ...a, extras: a.extras ?? [], aiTried: a.aiTried ?? false }));
    return { ...d, loaded: true, ads: [...restored, ...d.ads], offer: d.offer || saved?.offer || '', pageId: d.pageId || saved?.pageId || '', useIg: saved ? saved.useIg : d.useIg };
  });
  ensurePoller();
}

// ── Uploading ──
const UPLOADS_AT_ONCE = 4;
let running = 0;
const waitingForSlot: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= UPLOADS_AT_ONCE) await new Promise<void>((r) => waitingForSlot.push(r));
  running++;
  try { return await fn(); } finally { running--; waitingForSlot.shift()?.(); }
}

export async function uploadItem(acct: string, itemId: string) {
  const item = findItem(acct, itemId);
  if (!item?.file) return;
  patchItem(acct, itemId, { phase: 'uploading', progress: 0, error: '' });
  let last = 0;
  try {
    const m = await slot(() => uploadMedia(item.file!, acct, (p) => { if (p - last >= 0.01 || p === 1) { last = p; patchItem(acct, itemId, { progress: p }); } }));
    patchItem(acct, itemId, { media: m, w: m.w, h: m.h, ratio: closestRatio(m.w, m.h), localUrl: m.videoUrl, phase: m.videoStatus === 'processing' ? 'processing' : 'ready', progress: 1 });
    ensurePoller();
  } catch (e) {
    patchItem(acct, itemId, { phase: 'error', error: errorText(e) });
  }
}

// Meta processes each uploaded video before an ad can use it: check every few seconds until each is ready.
let poller: ReturnType<typeof setInterval> | null = null;
function ensurePoller() {
  if (poller) return;
  const tick = async () => {
    let any = false;
    for (const [acct, d] of Object.entries(state.drafts)) {
      for (const a of d.ads) {
        for (const it of [a.main, a.story, a.wide]) {
          if (!it || it.phase !== 'processing' || !it.media?.videoId) continue;
          any = true;
          try {
            const s = await apiGet<{ status: string }>('video-status', { video: it.media.videoId });
            if (s.status === 'ready') {
              patchItem(acct, it.id, { phase: 'ready' });
              if (it.media.tempUrl) void apiPost('discard-video-file', { url: it.media.tempUrl }).catch(() => undefined);
            } else if (s.status === 'error') patchItem(acct, it.id, { phase: 'error', error: 'Meta couldn’t process this video. Remove it and upload a different file.' });
          } catch { /* try again on the next round */ }
        }
      }
    }
    if (!any && poller) { clearInterval(poller); poller = null; }
  };
  poller = setInterval(tick, 4000);
  void tick();
}

// ── Adding files ──
let seq = 0;
const nid = (p: string) => `${p}${Date.now().toString(36)}${++seq}`;
const stem = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
// "summer-sale_9x16.mp4" and "summer-sale_1x1.jpg" are one ad: the same name apart from the size.
const SIZE_WORDS = /[\s_.\-]*(\b|_)(1[x:×]1|4[x:×]5|9[x:×]16|16[x:×]9|1080[x×]1080|1080[x×]1350|1080[x×]1920|1920[x×]1080|square|feed|story|stories|reels?|vertical|portrait|landscape)(?=$|[\s_.\-])/gi;
const pairKey = (fileName: string) => fileName.replace(/\.[^.]+$/, '').replace(SIZE_WORDS, '').replace(/[\s_.\-]+/g, ' ').trim().toLowerCase();

export const siteKey = (acct: string) => `bulk-launch:site:${acct}`;
export const lastSite = (acct: string) => { try { return localStorage.getItem(siteKey(acct)) || ''; } catch { return ''; } };
export const rememberSite = (acct: string, url: string) => { try { if (url) localStorage.setItem(siteKey(acct), url); } catch { /* optional */ } };

const newItem = (file: File, w: number, h: number): Item => ({
  id: nid('i'), fileName: file.name, size: file.size, isVideo: file.type.startsWith('video/'), file, phase: 'uploading', progress: 0, error: '',
  media: null, ratio: closestRatio(w, h), w, h, localUrl: '',
});
const isVertical = (i: Item) => i.ratio === '9:16';

/** Checks the files, pairs a vertical file with its same-named other-size file, and starts uploading all of them. */
export async function addFiles(acct: string, files: File[], defaultSite = '') {
  await loadDraft(acct);
  const refused: string[] = [];
  const ok: File[] = [];
  for (const f of files) { const why = refuseFile(f); if (why) refused.push(`${f.name}: ${why}`); else ok.push(f); }
  const items = await Promise.all(ok.map(async (f) => { const d = (await measure(f)) || { w: 0, h: 0 }; return newItem(f, d.w, d.h); }));
  const groups = new Map<string, Item[]>();
  for (const it of items) { const k = pairKey(it.fileName) || it.id; groups.set(k, [...(groups.get(k) || []), it]); }
  const link = defaultSite || lastSite(acct);
  const ads: BulkAd[] = [];
  let paired = 0;
  const make = (main: Item, story: Item | null, wide: Item | null): BulkAd => ({
    id: nid('a'), name: stem(main.fileName).replace(SIZE_WORDS, '').trim() || stem(main.fileName), main, story, wide,
    copy: { ...EMPTY_COPY, cta: 'SHOP_NOW', link }, extras: [], aiBusy: false, aiTried: false, aiNote: '', selected: false, launch: 'idle', launchNote: '',
  });
  // Files with the same name (apart from the size) are one ad; each goes to the slot its shape fits (9:16 Stories and Reels, 4:5 / 1:1 Feeds, 16:9 right column).
  for (const g of Array.from(groups.values())) {
    const arr = arrangeSizes(g);
    if (!arr.main) continue;
    ads.push(make(arr.main, arr.story, arr.wide));
    if (arr.story || arr.wide) paired++;
    arr.extra.forEach((i) => ads.push(make(i, null, null)));
  }
  const notes = [...refused];
  if (paired) notes.push(`${paired} ${paired === 1 ? 'ad was' : 'ads were'} made from files with the same name: each file went to the placement that fits its shape (9:16 to Stories and Reels, 4:5 or 1:1 to Feeds, 16:9 to the right column).`);
  update(acct, (d) => ({ ...d, notes, ads: [...d.ads, ...ads] }));
  for (const a of ads) { void uploadItem(acct, a.main.id); if (a.story) void uploadItem(acct, a.story.id); if (a.wide) void uploadItem(acct, a.wide.id); }
  return ads.map((a) => a.id);
}

/**
 * Adds sizes to an ad. Each file goes where its shape fits, whichever box it was dropped on: a 9:16 file is the Stories and Reels version, a 4:5 or 1:1 one is
 * the Feeds version, a 16:9 one is for the right column and search. A new file replaces an older one of the same kind. What happened is said in a note.
 */
export async function addSizes(acct: string, adId: string, files: File[]) {
  const notes: string[] = [];
  const ok: File[] = [];
  for (const f of files) { const why = refuseFile(f); if (why) notes.push(`${f.name}: ${why}`); else ok.push(f); }
  const fresh = await Promise.all(ok.map(async (f) => { const d = (await measure(f)) || { w: 0, h: 0 }; return newItem(f, d.w, d.h); }));
  const ad = state.drafts[acct]?.ads.find((x) => x.id === adId);
  if (!ad || !fresh.length) { if (notes.length) patchDraft(acct, { notes }); return; }
  const old = [ad.main, ad.story, ad.wide].filter(Boolean) as Item[];
  const arr = arrangeSizes([...fresh, ...old]); // new files first: they win over older ones of the same kind
  for (const f of fresh) {
    const where = arr.main === f ? (arr.main.ratio === '9:16' ? SLOT_NAME.story : arr.main.ratio === '16:9' ? SLOT_NAME.wide : SLOT_NAME.feed) : arr.story === f ? SLOT_NAME.story : arr.wide === f ? SLOT_NAME.wide : null;
    notes.push(where ? `${f.fileName} is ${f.ratio}, so it went to ${where}.` : `${f.fileName} is ${f.ratio}, and this ad already has that size, so it was not added.`);
  }
  if (!arr.main) return;
  mapAd(acct, adId, (a) => ({ ...a, main: arr.main as Item, story: arr.story, wide: arr.wide }));
  patchDraft(acct, { notes });
  for (const f of fresh) if (f === arr.main || f === arr.story || f === arr.wide) void uploadItem(acct, f.id);
}

export const removeSlot = (acct: string, adId: string, slot: Exclude<Slot, 'feed'>) => mapAd(acct, adId, (a) => ({ ...a, [slot]: null }));
export const removeAds = (acct: string, ids: string[]) => update(acct, (d) => ({ ...d, ads: d.ads.filter((a) => !ids.includes(a.id)) }));
/** The ads that launched are taken out of the library; the ones that failed stay for another try. */
export const removeLaunched = (acct: string) => update(acct, (d) => { const ads = d.ads.filter((a) => a.launch !== 'done'); return { ...d, ads, notes: ads.length ? d.notes : [] }; });
export const clearDraft = (acct: string) => update(acct, (d) => ({ ...d, ads: [], notes: [], run: null }));

// ── Writing the text with AI ──
const AI_AT_ONCE = 2;
let aiRunning = 0;
const aiWaiting: (() => void)[] = [];
async function aiSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (aiRunning >= AI_AT_ONCE) await new Promise<void>((r) => aiWaiting.push(r));
  aiRunning++;
  try { return await fn(); } finally { aiRunning--; aiWaiting.shift()?.(); }
}

export interface AiContext { brand: string; offer: string }

/** Asks the AI for different versions of an ad's text from its image or video (as many as the person set, 1 to 5). The first goes in the ad's own boxes, the others become versions 2 and up. */
export async function writeAdCopy(acct: string, adId: string, ctx: AiContext, count = getDefaultVersions()) {
  const a = state.drafts[acct]?.ads.find((x) => x.id === adId);
  const m = a?.main.media;
  if (!a || !m || a.aiBusy) return;
  patchAd(acct, adId, { aiBusy: true, aiTried: true, aiNote: '' });
  // What the person had typed when the AI was asked: if they type while it works, their text stays (the AI's versions are added next to it).
  const asked = { message: a.copy.message, headline: a.copy.headline, description: a.copy.description };
  try {
    const r = await aiSlot(() => apiPost<CopyResult>('ai-copy', {
      accountId: acct, kind: m.videoId ? 'VIDEO' : 'IMAGE', imageHash: m.imageHash, videoId: m.videoId, versions: count,
      pageName: ctx.brand, link: a.copy.link.trim(), cta: CTAS.find((c) => c.key === a.copy.cta)?.label || '', language: 'EN', offer: ctx.offer,
      draft: { message: a.copy.message, headline: a.copy.headline, description: a.copy.description },
    }));
    const all = r.copies?.length ? r.copies : [r.copy];
    const toVersion = (o: (typeof all)[number]) => ({ message: o.primary_text, headline: o.headline, description: o.description });
    const warn = all.map((o, i) => (o.warnings?.length ? `${all.length > 1 ? `Version ${i + 1}: ` : ''}${o.warnings.join(' ')}` : '')).filter(Boolean).join(' ');
    mapAd(acct, adId, (x) => {
      const typed = x.copy.message !== asked.message || x.copy.headline !== asked.headline || x.copy.description !== asked.description;
      if (typed) {
        // The person typed while the AI was writing: their text is version 1 and stays as it is; the AI's versions come after it.
        return { ...x, extras: all.slice(0, count - 1).map(toVersion), aiBusy: false, aiNote: `You typed while the AI was writing, so your text stays as Version 1 and the AI's versions were added after it. ${warn}`.trim() };
      }
      return {
        ...x,
        copy: { ...x.copy, message: all[0].primary_text, headline: all[0].headline, description: all[0].description },
        extras: all.slice(1, count).map(toVersion),
        aiBusy: false,
        aiNote: warn,
      };
    });
  } catch (e) {
    patchAd(acct, adId, { aiBusy: false, aiNote: errorText(e) });
  }
}

// ── What an ad still needs ──
export const validUrl = (u: string) => /^https?:\/\/\S+\.\S+/.test(u.trim());
export function adNeeds(a: BulkAd): string[] {
  const n: string[] = [];
  if (a.main.phase === 'uploading' || a.main.phase === 'processing' || a.story?.phase === 'uploading' || a.story?.phase === 'processing' || a.wide?.phase === 'uploading' || a.wide?.phase === 'processing') n.push('still uploading');
  if (a.main.phase === 'error' || a.story?.phase === 'error' || a.wide?.phase === 'error') n.push('upload failed');
  if (!a.name.trim()) n.push('a name');
  if (!a.copy.message.trim()) n.push('primary text');
  if (!validUrl(a.copy.link)) n.push('a website (https://…)');
  return n;
}
export const adReady = (a: BulkAd) => a.launch !== 'done' && adNeeds(a).length === 0;

// ── Launching ──
const ADSETS_PER_CALL = 25; // a launch call adds one ad to each of these ad sets (a few at a time) within its five minutes
const ADS_AT_ONCE = 3;

export interface LaunchParams {
  adIds: string[]; targets: AdsetLite[]; pageId: string; igId: string; status: 'PAUSED' | 'ACTIVE'; currency: string;
}

export function formFor(a: BulkAd, pageId: string, igId: string): FormState {
  const f = adFirstForm();
  const m = a.main.media!; const s = a.story?.media; const w = a.wide?.media;
  return {
    ...f,
    ad: {
      ...f.ad, kind: 'UPLOAD', name: a.name.trim(), pageId, instagramUserId: igId,
      imageHash: m.imageHash, imageName: m.imageName, videoId: m.videoId, videoStatus: m.videoId ? 'ready' : '', ratio: a.main.ratio,
      storyImageHash: s?.imageHash || '', storyImageName: s?.imageName || '', storyVideoId: s?.videoId || '', storyVideoStatus: s?.videoId ? 'ready' : '', storyRatio: '9:16',
      wideImageHash: w?.imageHash || '', wideVideoId: w?.videoId || '', wideRatio: '16:9',
      message: a.copy.message, headline: a.copy.headline, description: a.copy.description, cta: a.copy.cta, link: a.copy.link.trim(),
      extraTexts: a.extras.filter((x) => x.message.trim()),
    },
  };
}

export async function launchAds(acct: string, p: LaunchParams) {
  const ads = (state.drafts[acct]?.ads ?? []).filter((a) => p.adIds.includes(a.id) && adReady(a));
  const total = ads.length * p.targets.length;
  update(acct, (d) => ({ ...d, run: { active: true, total, finished: 0, adsCreated: 0, failedAds: 0, label: '', startedAt: Date.now() } }));
  const bump = (n: number, created: number) => update(acct, (d) => (d.run ? { ...d, run: { ...d.run, finished: d.run.finished + n, adsCreated: d.run.adsCreated + created } } : d));

  const one = async (a: BulkAd) => {
    patchAd(acct, a.id, { launch: 'launching', launchNote: '', launchDone: 0, launchTotal: p.targets.length, launchIssues: [], launchAdded: 0 });
    let added = 0;
    const issues: string[] = [];
    for (let i = 0; i < p.targets.length; i += ADSETS_PER_CALL) {
      const chunk = p.targets.slice(i, i + ADSETS_PER_CALL);
      let created = 0;
      try {
        const res = await apiPost<LaunchResult>('launch', { accountId: acct, currency: p.currency, mode: 'AD_ONLY', status: p.status, form: formFor(a, p.pageId, p.igId), targetAdset: chunk[0], targetAdsets: chunk });
        created = res.created.ads.length;
        for (const f of res.failures || []) issues.push(`${f.adset}: ${f.error.userMessage || f.error.message}`);
        if (!res.ok && res.error) issues.push(res.error.userMessage || res.error.message);
        if (res.warning) issues.push(res.warning);
      } catch (e) { issues.push(errorText(e)); }
      added += created;
      bump(chunk.length, created);
      patchAd(acct, a.id, { launchDone: Math.min(i + chunk.length, p.targets.length), launchAdded: added, launchIssues: [...issues] });
    }
    const ok = added > 0;
    patchAd(acct, a.id, { launchDone: p.targets.length, launchAdded: added, launchIssues: issues, launch: ok ? 'done' : 'failed', selected: ok ? false : true, launchNote: issues.length ? issues.join(' · ') : `Added to ${p.targets.length} ad ${p.targets.length === 1 ? 'set' : 'sets'}` });
    if (!ok) update(acct, (d) => (d.run ? { ...d, run: { ...d.run, failedAds: d.run.failedAds + 1 } } : d));
  };

  let next = 0;
  await Promise.all(Array.from({ length: Math.min(ADS_AT_ONCE, ads.length) }, async () => { while (next < ads.length) await one(ads[next++]); }));
  update(acct, (d) => (d.run ? { ...d, run: { ...d.run, active: false } } : d));
}
