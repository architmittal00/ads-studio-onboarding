'use client';
import { Check, ChevronLeft, Copy as CopyIcon, Eye, Globe, Image as ImageIcon, Monitor, RefreshCw, Rocket, Smartphone, Sparkles, Square, Trash2, Upload, Video, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAiStatus } from '@/launch-ad/lib/ai-client';
import { COPY_LIMITS } from '@/launch-ad/lib/ai-types';
import { type BulkAd, type Copy, type Version, EMPTY_COPY, adNeeds, adReady, addExtra, validUrl, addFiles, clearDraft, launchAds, loadDraft, patchAd, patchDraft, lastSite, rememberSite, removeAds, removeLaunched, removeVersion, removeSlot, setCopy, setExtra, addSizes, uploadItem, useDraft, writeAdCopy } from '@/launch-ad/lib/bulk-store';
import { setDefaultVersions, useDefaultVersions } from '@/launch-ad/lib/versions';
import VersionTabs, { VersionsSetting } from './VersionTabs';
import { apiGet, errorText } from '@/launch-ad/lib/client-api';
import { SLOT_HINT, SLOT_NAME, slotOf, type Slot } from '@/launch-ad/lib/sizes';
import { CTAS } from '@/launch-ad/lib/constants';
import { driveConfigured, pickManyFromDrive } from '@/launch-ad/lib/google-drive';
import { useAsync, useLaunchAccountId, useLaunchAccounts } from '@/launch-ad/lib/hooks';
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_BYTES } from '@/launch-ad/lib/media-upload';
import { track } from '@/lib/analytics';
import BulkAdPreview from './BulkAdPreview';
import AdsetPicker, { type LiteAdset } from './AdsetPicker';
import PageHeader, { AccountNotices, AdAccountPill } from './PageHeader';
import LegalLinks from './LegalLinks';
import { Avatar, Field, Loading, SearchSelect, Select, TextInput, Toggle } from './ui';

interface Page { id: string; name: string; website?: string; picture?: { data?: { url?: string } }; instagram_business_account?: { id: string; username?: string; profile_picture_url?: string } }

const AUTO_AI_KEY = 'bulk-launch:auto-ai';
const DRIVE_TYPES = 'image/jpeg,image/png,video/mp4,video/quicktime';
const ACCEPT = 'image/jpeg,image/png,video/mp4,video/quicktime';
const SLOT_SHORT: Record<Slot, string> = { feed: 'Feed', story: 'Stories', wide: 'Wide' };
const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const siteOf = (p?: Page): string => {
  const first = (p?.website || '').split(/[\s,]+/).find(Boolean) || '';
  return first ? (/^https?:\/\//i.test(first) ? first : `https://${first}`) : '';
};

/** A small picture of the file with its size and kind. */
function Thumb({ item, label }: { item: BulkAd['main']; label?: string }) {
  const url = item.media?.imageUrl;
  return (
    <div className="bulk-thumb" style={url ? { backgroundImage: `url("${url}")` } : undefined}>
      {!url && item.phase !== 'error' ? <span className="spinner" /> : null}
      {item.phase === 'uploading' || item.phase === 'processing' ? <span className="bulk-thumb-bar"><i style={{ width: `${Math.round((item.phase === 'processing' ? 1 : item.progress) * 100)}%` }} /></span> : null}
      <span className="bulk-vid">{label ? `${label} · ` : ''}{item.isVideo ? 'Video' : 'Image'} · {item.ratio}</span>
    </div>
  );
}

/** The Google Drive mark (drawn here; brand colours are the one place literal colours are allowed). */
function DriveLogo({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 87.3 78" aria-hidden="true" focusable="false">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0-1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>
  );
}

/** What the page looks like before anything is uploaded: a centered start, the sizes that work, and the three steps. */
function BulkEmpty({ over, setOver, onFiles, pick, drive, driveNote }: {
  over: boolean; setOver: (v: boolean) => void; onFiles: (f: File[]) => void; pick: () => void; drive: (() => void) | null; driveNote: string | null;
}) {
  const sizes = [
    { icon: <Square size={18} strokeWidth={1.6} />, name: 'Square', ratio: '1:1', where: 'Feeds' },
    { icon: <ImageIcon size={18} strokeWidth={1.6} />, name: 'Portrait', ratio: '4:5', where: 'Feeds, in-stream' },
    { icon: <Smartphone size={18} strokeWidth={1.6} />, name: 'Vertical', ratio: '9:16', where: 'Stories, Reels' },
    { icon: <Monitor size={18} strokeWidth={1.6} />, name: 'Landscape', ratio: '16:9', where: 'Right column, search' },
  ];
  return (
    <div className="bulk-empty">
      <span className="bulk-empty-badge"><Rocket size={22} strokeWidth={1.8} /></span>
      <h2 className="bulk-empty-title">Launch many ads in minutes</h2>
      <p className="bulk-empty-sub">Add your images and videos, let the AI write the text, then send them all to your ad sets in one go.</p>
      <div
        className={`bulk-empty-drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(Array.from(e.dataTransfer.files || [])); }}
      >
        <span className="bulk-empty-up"><Upload size={26} strokeWidth={1.6} /></span>
        <b>Drop your images and videos here</b>
        <span className="hint" style={{ margin: 0 }}>JPG, PNG, MP4 or MOV. Any size: each file goes where it fits.</span>
        <div className="bulk-empty-actions">
          <button type="button" className="btn-primary" onClick={pick}><Upload size={14} /> Upload from your computer</button>
          {drive ? <button type="button" className="btn-ghost bulk-drive" disabled={driveNote !== null} onClick={drive}><DriveLogo /> {driveNote ?? 'Choose from Google Drive'}</button> : null}
        </div>
      </div>
      <div className="bulk-sizes" aria-label="Sizes that work">
        {sizes.map((z) => (
          <div key={z.ratio} className="bulk-size">
            <span className="bulk-size-icon">{z.icon}</span>
            <b>{z.name} <span>{z.ratio}</span></b>
            <span className="hint" style={{ margin: 0 }}>{z.where}</span>
          </div>
        ))}
      </div>
      <ol className="bulk-how">
        <li><span><ImageIcon size={14} /></span><b>1. Add creatives</b><i>Images and videos, in any size</i></li>
        <li><span><Sparkles size={14} /></span><b>2. AI writes the text</b><i>Three versions each. You can edit them</i></li>
        <li><span><Rocket size={14} /></span><b>3. Pick ad sets, launch</b><i>Paused first, so you can check</i></li>
      </ol>
    </div>
  );
}

type Toast = { id: number; tone: 'ok' | 'warn' | 'info'; text: string };

/** Short messages that fade by themselves (and can be closed): they never push the page down. */
function Toasts({ items, onClose }: { items: Toast[]; onClose: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="bulk-toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`bulk-toast ${t.tone}`}>
          <span>{t.text}</span>
          <button type="button" aria-label="Dismiss" onClick={() => onClose(t.id)}><X size={12} /></button>
        </div>
      ))}
    </div>
  );
}

/** Asked right after files are added (and from "Set website for all"): where the ads send people. One click when the last website is already filled in. */
function SiteDialog({ count, initial, upload, onUse, onSkip }: { count: number; initial: string; upload: boolean; onUse: (url: string) => void; onSkip: () => void }) {
  const [url, setUrl] = useState(initial);
  const ok = validUrl(url);
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Website for the ads" onClick={(e) => { if (e.target === e.currentTarget) onSkip(); }}>
      <div className="modal bulk-site-modal">
        <span className="bulk-site-badge"><Globe size={20} /></span>
        <h2 className="section-title" style={{ margin: '10px 0 4px' }}>Where should {count === 1 ? 'this ad' : `these ${count} ads`} send people?</h2>
        <p className="hint" style={{ margin: 0 }}>{upload ? 'The AI uses this page to write the text, so it is asked before the text is written. You can change the website of any single ad later.' : 'This replaces the website of every ad that has not launched yet.'}</p>
        <div className="bulk-site-input">
          <TextInput autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://yourstore.com/product" onKeyDown={(e) => { if (e.key === 'Enter' && ok) onUse(url.trim()); }} aria-label="Website URL" />
          {url.trim() && !ok ? <span className="hint bulk-bad" style={{ margin: 0 }}>Start with https://</span> : null}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onSkip}>{upload ? 'Skip for now' : 'Cancel'}</button>
          <button type="button" className="btn-primary" disabled={!ok} onClick={() => onUse(url.trim())}>Use for {count === 1 ? 'this ad' : `all ${count} ads`}</button>
        </div>
      </div>
    </div>
  );
}

/** Bulk Launch Ads: upload many images and videos, finish the text, pick the ads that are ready, then choose ad sets in a pop-up and launch. */
export default function BulkLaunchApp() {
  const accounts = useLaunchAccounts();
  const [accountId, setAccountId] = useLaunchAccountId(accounts);
  const account = useMemo(() => accounts.data?.find((a) => a.id === accountId), [accounts.data, accountId]);
  useEffect(() => { if (accountId) void loadDraft(accountId); }, [accountId]);
  // Start loading what the ad set pop-up needs as soon as the account is known, so it opens with the list ready.
  useEffect(() => {
    if (!accountId) return;
    void apiGet('adsets-lite', { account: accountId }).catch(() => undefined);
  }, [accountId]);

  const draft = useDraft(accountId);
  const { ads, notes, offer, pageId, useIg, run } = draft;
  const ai = useAiStatus();
  const aiOn = !!ai?.enabled;
  const pages = useAsync<Page[]>('pages', () => apiGet('pages'));
  const page = pages.data?.find((p) => p.id === pageId);
  const ig = page?.instagram_business_account;

  const [over, setOver] = useState(false);
  const [driveNote, setDriveNote] = useState<string | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  const [all, setAll] = useState<Copy>(EMPTY_COPY);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const toast = (tone: Toast['tone'], text: string) => {
    const id = ++toastSeq.current;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'warn' ? 10000 : 6000);
  };
  const [askSite, setAskSite] = useState<{ ids: string[]; upload: boolean } | null>(null);
  const [offerOpen, setOfferOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [launchOpen, setLaunchOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const storyInput = useRef<HTMLInputElement>(null);
  const storyFor = useRef('');

  const ready = ads.filter(adReady);
  const selected = ads.filter((a) => a.selected && adReady(a));
  const working = ads.filter((a) => a.main.phase === 'uploading' || a.main.phase === 'processing' || a.wide?.phase === 'uploading' || a.wide?.phase === 'processing' || a.story?.phase === 'uploading' || a.story?.phase === 'processing').length;
  const failed = ads.filter((a) => a.main.phase === 'error' || a.story?.phase === 'error' || a.wide?.phase === 'error').length;
  const launched = ads.filter((a) => a.launch === 'done').length;
  const busy = !!run?.active;

  const select = (id: string, on: boolean) => patchAd(accountId, id, { selected: on });
  const selectAllReady = (on: boolean) => ads.forEach((a) => { if (adReady(a) && a.selected !== on) patchAd(accountId, a.id, { selected: on }); });

  const add = async (files: File[]) => {
    if (!account || !files.length) return;
    const ids = await addFiles(accountId, files, siteOf(page));
    if (ids.length) { track('bulk_ads_files_added', { count: files.length, ads: ids.length }); setAskSite({ ids, upload: true }); }
  };
  const fromDrive = async () => {
    if (!account) return;
    setDriveNote('Opening Google Drive…');
    try {
      const picked: File[] = [];
      const { refused } = await pickManyFromDrive(
        DRIVE_TYPES,
        (d) => (/^video\//.test(d.mimeType) ? (d.sizeBytes > MAX_VIDEO_BYTES ? 'Video must be under 1 GB.' : null) : d.sizeBytes > MAX_IMAGE_UPLOAD_BYTES ? 'Image must be under 30 MB.' : null),
        (f) => { picked.push(f); },
        (frac, name, i, n) => setDriveNote(`Fetching ${i} of ${n}: ${name} ${Math.round(frac * 100)}%`),
      );
      if (picked.length) await add(picked);
      if (refused.length) patchDraft(accountId, { notes: refused.map((r) => `${r.name}: ${r.reason}`) });
    } catch (e) {
      patchDraft(accountId, { notes: [errorText(e)] });
    } finally {
      setDriveNote(null);
    }
  };

  const applyToAll = () => {
    const fields = (Object.keys(all) as (keyof Copy)[]).filter((k) => all[k].trim());
    if (!fields.length) return;
    const targets = ads.filter((a) => a.launch !== 'done');
    targets.forEach((a) => setCopy(accountId, a.id, Object.fromEntries(fields.map((k) => [k, all[k]]))));
    if (all.link.trim()) rememberSite(accountId, all.link.trim());
    toast('ok', `Applied to ${targets.length} ${targets.length === 1 ? 'ad' : 'ads'}. You can still change any single ad.`);
    track('bulk_ads_apply_to_all', { ads: targets.length, fields: fields.length });
    setAll(EMPTY_COPY); setAllOpen(false);
  };

  // The AI writes the chosen number of versions (default 3) of every ad's text as soon as its file is ready, unless switched off. It only does this once per
  // ad and only for an ad with no text yet, so it never overwrites what a person wrote.
  const [autoAi, setAutoAi] = useState(true);
  useEffect(() => { try { if (localStorage.getItem(AUTO_AI_KEY) === 'off') setAutoAi(false); } catch { /* optional */ } }, []);
  const changeAutoAi = (on: boolean) => { setAutoAi(on); try { localStorage.setItem(AUTO_AI_KEY, on ? 'on' : 'off'); } catch { /* optional */ } };
  const aiContext = { brand: page?.name || account?.name || '', offer };
  const aiContextRef = useRef(aiContext);
  aiContextRef.current = aiContext;
  useEffect(() => {
    if (!aiOn || !autoAi || !draft.loaded || askSite) return; // the AI uses the website, so it waits until it has been asked
    ads.forEach((a) => {
      if (a.main.phase === 'ready' && !a.aiTried && !a.aiBusy && !a.copy.message.trim() && a.launch === 'idle') void writeAdCopy(accountId, a.id, aiContextRef.current);
    });
  }, [ads, aiOn, autoAi, draft.loaded, accountId, askSite]);
  const writeWithAi = (a: BulkAd) => void writeAdCopy(accountId, a.id, aiContext);
  const writeAll = () => {
    const todo = ads.filter((a) => a.main.phase === 'ready' && a.launch !== 'done');
    track('bulk_ads_ai_write_all', { count: todo.length });
    todo.forEach((a) => void writeAdCopy(accountId, a.id, aiContext));
  };
  // What the AI is doing, said out loud: a small pill while it writes, and a toast when it is done.
  const aiBusyCount = ads.filter((a) => a.aiBusy).length;
  const aiDone = ads.filter((a) => a.aiTried && !a.aiBusy && a.copy.message.trim() && a.launch === 'idle').length;
  const wasBusy = useRef(0);
  useEffect(() => {
    if (wasBusy.current > 0 && aiBusyCount === 0 && aiDone > 0) toast('ok', `The AI wrote the text for ${aiDone} ${aiDone === 1 ? 'ad' : 'ads'}. Read it before you launch.`);
    wasBusy.current = aiBusyCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the change from writing to done matters
  }, [aiBusyCount]);
  const applyAskedSite = (url: string) => {
    const ids = askSite?.ids ?? [];
    const targets = ads.filter((a) => ids.includes(a.id) && a.launch !== 'done');
    targets.forEach((a) => setCopy(accountId, a.id, { link: url }));
    rememberSite(accountId, url);
    track('bulk_ads_site_for_all', { ads: targets.length, from: askSite?.upload ? 'upload' : 'button' });
    toast('ok', `Website set on ${targets.length} ${targets.length === 1 ? 'ad' : 'ads'}.`);
    setAskSite(null);
  };
  // The page's notes (what was added, what was refused, where a file went) are toasts: they fade by themselves and never push the page down.
  useEffect(() => {
    if (!notes.length) return;
    notes.slice(0, 3).forEach((n) => toast('warn', n));
    patchDraft(accountId, { notes: [] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new set of notes is the trigger
  }, [notes]);
  const [ver, setVer] = useState<Record<string, number>>({});
  const defVers = useDefaultVersions();

  return (
    <div className="content wide">
      <PageHeader title="Bulk Launch Ads" sub="Upload your creatives, finish the text, pick the ads that are ready, then choose where they run.">
        <AdAccountPill accounts={accounts} value={accountId} onChange={(id) => { setAccountId(id); setLaunchOpen(false); setPreview(null); }} />
      </PageHeader>
      <AccountNotices accounts={accounts} />

      {!account ? null : (
        <>
          <input ref={input} type="file" multiple accept={ACCEPT} style={{ display: 'none' }} onChange={(e) => { void add(Array.from(e.target.files || [])); e.target.value = ''; }} />
          <input ref={storyInput} type="file" multiple accept={ACCEPT} style={{ display: 'none' }} onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length && storyFor.current) void addSizes(accountId, storyFor.current, fs); e.target.value = ''; }} />

          {!ads.length ? (
            <BulkEmpty over={over} setOver={setOver} onFiles={(f) => void add(f)} pick={() => input.current?.click()} drive={driveConfigured() ? fromDrive : null} driveNote={driveNote} />
          ) : (
            <div
              className={`bulk-drop compact ${over ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); void add(Array.from(e.dataTransfer.files || [])); }}
            >
              <span className="drop-icon"><Upload size={18} strokeWidth={1.8} /></span>
              <div className="drop-text">
                <b>Add more creatives</b>
                <span className="hint" style={{ margin: 0 }}>Drop files here. Each one is placed by its shape: 9:16 for Stories and Reels, 4:5 or 1:1 for Feeds.</span>
              </div>
              <div className="drop-actions">
                <button type="button" className="btn-ghost" onClick={() => input.current?.click()}><Upload size={14} /> From your computer</button>
                {driveConfigured() ? <button type="button" className="btn-ghost bulk-drive" disabled={driveNote !== null} onClick={fromDrive}><DriveLogo /> {driveNote ?? 'From Google Drive'}</button> : null}
              </div>
            </div>
          )}
          {ads.length ? (
            <>
              <div className="bulk-head">
                <label className="bulk-all-check">
                  <input type="checkbox" disabled={!ready.length || busy} checked={ready.length > 0 && selected.length === ready.length} onChange={(e) => selectAllReady(e.target.checked)} />
                  <span><b>{selected.length}</b> of {ready.length} ready {ready.length === 1 ? 'ad' : 'ads'} selected</span>
                </label>
                <span className="hint bulk-counts">{ads.length} {ads.length === 1 ? 'ad' : 'ads'}{working ? ` · ${working} uploading` : ''}{failed ? ` · ${failed} failed` : ''}{launched ? ` · ${launched} launched` : ''}</span>
                {aiBusyCount > 0 ? <span className="bulk-ai-pill" role="status"><span className="spinner" /> The AI is writing the text for {aiBusyCount} {aiBusyCount === 1 ? 'ad' : 'ads'}…</span> : null}
                <span className="bulk-head-actions">
                  <button type="button" className="btn-ghost sm" disabled={busy} onClick={() => setAskSite({ ids: ads.filter((a) => a.launch !== 'done').map((a) => a.id), upload: false })}><Globe size={13} /> Website for all</button>
                  {aiOn ? <button type="button" className="btn-ghost sm" onClick={() => setOfferOpen(!offerOpen)}><Sparkles size={13} /> Offer for the AI</button> : null}
                  <button type="button" className="btn-ghost sm" aria-expanded={allOpen} onClick={() => setAllOpen(!allOpen)}><CopyIcon size={13} /> Fill the same details in every ad</button>
                  {aiOn ? <button type="button" className="btn-ghost sm" disabled={!ads.some((a) => a.main.phase === 'ready') || ads.some((a) => a.aiBusy)} onClick={writeAll}><Sparkles size={13} /> {defVers === 1 ? 'Write with AI for all' : `Write ${defVers} versions with AI for all`}</button> : null}
                  {aiOn ? <label className="bulk-auto-ai" title={`Write ${defVers === 1 ? 'the text' : `${defVers} versions`} of each ad as soon as its file is ready`}><input type="checkbox" checked={autoAi} onChange={(e) => changeAutoAi(e.target.checked)} /> Write text with AI automatically</label> : null}
                  <VersionsSetting value={defVers} onChange={setDefaultVersions} />
                  <button type="button" className="btn-ghost sm" disabled={busy} onClick={() => { if (confirmClear()) clearDraft(accountId); }}><X size={13} /> Clear all</button>
                </span>
              </div>

              {allOpen ? (
                <div className="card bulk-all">
                  <p className="note">Only the boxes you fill in are written, and they replace what each ad has now. Leave a box empty to keep each ad&apos;s own.</p>
                  <Field label="Primary text"><textarea className="input" rows={3} maxLength={COPY_LIMITS.primary * 2} value={all.message} onChange={(e) => setAll({ ...all, message: e.target.value })} placeholder="The text above the image or video" /></Field>
                  <div className="row field">
                    <Field label="Headline"><TextInput value={all.headline} onChange={(e) => setAll({ ...all, headline: e.target.value })} placeholder="Short and clear" /></Field>
                    <Field label="Description"><TextInput value={all.description} onChange={(e) => setAll({ ...all, description: e.target.value })} placeholder="Optional" /></Field>
                  </div>
                  <div className="row field">
                    <Field label="Call to action"><Select value={all.cta} onChange={(v) => setAll({ ...all, cta: v })} options={CTAS} placeholder="Leave each ad's own" /></Field>
                    <Field label="Website URL"><TextInput value={all.link} onChange={(e) => setAll({ ...all, link: e.target.value })} placeholder="https://yourstore.com" /></Field>
                  </div>
                  <div className="bulk-actions">
                    <button type="button" className="btn-primary sm" disabled={!Object.values(all).some((v) => v.trim())} onClick={applyToAll}>Apply to {ads.filter((a) => a.launch !== 'done').length} ads</button>
                    <button type="button" className="btn-link" onClick={() => { setAllOpen(false); setAll(EMPTY_COPY); }}>Cancel</button>
                  </div>
                </div>
              ) : null}
              {aiOn ? (
                offerOpen || offer.trim() ? (
                  <Field label="Offer or details for the AI (optional)" hint="The AI only mentions an offer if you write it here.">
                    <TextInput value={offer} onChange={(e) => patchDraft(accountId, { offer: e.target.value })} placeholder="e.g. Free shipping on prepaid orders" />
                  </Field>
                ) : null
              ) : null}

              <div className="bulk-list">
                {ads.map((a) => {
                  const c = a.copy;
                  const v = Math.min(ver[a.id] ?? 0, a.extras.length);
                  const t = v === 0 ? c : a.extras[v - 1];
                  const setText = (p: Partial<Version>) => (v === 0 ? setCopy(accountId, a.id, p) : setExtra(accountId, a.id, v - 1, p));
                  const needs = adNeeds(a);
                  const locked = busy || a.launch === 'launching' || a.launch === 'done';
                  const editable = (a.main.phase === 'ready' || a.main.phase === 'processing') && !a.story?.error && !a.wide?.error;
                  return (
                    <div key={a.id} className={`bulk-row ${a.launch} ${a.selected && adReady(a) ? 'picked' : ''}`}>
                      <div className="bulk-pick">
                        <input type="checkbox" aria-label={`Select ${a.name || 'ad'}`} disabled={locked || needs.length > 0} checked={a.selected && needs.length === 0} onChange={(e) => select(a.id, e.target.checked)} title={needs.length ? `Needs ${needs.join(', ')}` : 'Select this ad'} />
                      </div>
                      <div className="bulk-media">
                        <Thumb item={a.main} label={a.story || a.wide ? SLOT_SHORT[slotOf(a.main.ratio)] : undefined} />
                        {a.story ? <Thumb item={a.story} label="Stories" /> : null}
                        {a.wide ? <Thumb item={a.wide} label="Wide" /> : null}
                      </div>
                      <div className="bulk-body">
                        <div className="bulk-top">
                          <TextInput value={a.name} disabled={locked} onChange={(e) => patchAd(accountId, a.id, { name: e.target.value })} aria-label="Ad name" placeholder="Ad name" />
                          <button type="button" className="icon-btn bordered" disabled={locked} onClick={() => removeAds(accountId, [a.id])} title="Remove" aria-label={`Remove ${a.name}`}><Trash2 size={14} /></button>
                        </div>
                        <div className="hint bulk-state">
                          {[a.main, a.story, a.wide].map((it, idx) => it ? (
                            <span key={it.id} className="bulk-file-state">
                              {a.story || a.wide ? <b>{idx === 0 ? SLOT_SHORT[slotOf(a.main.ratio)] : idx === 1 ? 'Stories' : 'Wide'}: </b> : null}
                              {it.phase === 'uploading' ? <>Uploading to Meta… {it.isVideo ? `${Math.round(it.progress * 100)}%` : ''}</>
                                : it.phase === 'processing' ? <>Meta is processing the video…</>
                                : it.phase === 'error' ? <><span className="bulk-bad">{it.error}</span>{it.file ? <> <button type="button" className="btn-link" disabled={busy} onClick={() => void uploadItem(accountId, it.id)}><RefreshCw size={11} /> Try again</button></> : null}</>
                                : <span className="ok-line"><Check size={12} /> Ready · {kb(it.size)}{it.w ? ` · ${it.w} × ${it.h}` : ''}{it.media?.resized ? ' · made smaller to fit' : ''}</span>}
                            </span>
                          ) : null)}
                        </div>
                        {editable ? (
                          <>
                            <VersionTabs
                              count={a.extras.length + 1} active={v} disabled={locked}
                              onSelect={(n) => setVer({ ...ver, [a.id]: n })}
                              onAdd={() => { addExtra(accountId, a.id); setVer({ ...ver, [a.id]: a.extras.length + 1 }); }}
                              onRemove={(n) => { removeVersion(accountId, a.id, n); setVer({ ...ver, [a.id]: 0 }); }}
                              note={a.extras.some((x) => x.message.trim()) ? `${1 + a.extras.filter((x) => x.message.trim()).length} versions go to Meta, which tests them against each other.` : undefined}
                            />
                            {a.aiBusy ? <div className="bulk-ai-row"><span className="spinner" /> <b>The AI is writing {defVers === 1 ? 'the text' : `${defVers} versions`}…</b> <span>You can type here; your words are kept.</span></div> : null}
                            <textarea className="input" rows={2} disabled={locked} value={t.message} onChange={(e) => setText({ message: e.target.value })} placeholder="Primary text" aria-label="Primary text" />
                            <div className="row bulk-two">
                              <TextInput value={t.headline} disabled={locked} onChange={(e) => setText({ headline: e.target.value })} placeholder="Headline" aria-label="Headline" />
                              <TextInput value={t.description} disabled={locked} onChange={(e) => setText({ description: e.target.value })} placeholder="Description" aria-label="Description" />
                            </div>
                            <div className="bulk-link">
                              <Select value={c.cta} disabled={locked} onChange={(v) => setCopy(accountId, a.id, { cta: v })} ariaLabel="Call to action" options={CTAS} />
                              <TextInput value={c.link} disabled={locked} onChange={(e) => setCopy(accountId, a.id, { link: e.target.value })} placeholder="https://yourstore.com" aria-label="Website URL" />
                            </div>
                            <div className="bulk-actions">
                              <button type="button" className="btn-ghost sm" onClick={() => setPreview(a.id)}><Eye size={13} /> Preview</button>
                              {aiOn ? <button type="button" className="btn-ghost sm" disabled={locked || a.main.phase !== 'ready' || a.aiBusy} onClick={() => void writeWithAi(a)}>{a.aiBusy ? <><span className="spinner" /> {defVers === 1 ? 'Writing…' : `Writing ${defVers} versions…`}</> : <><Sparkles size={13} /> {defVers === 1 ? 'Write with AI' : `Write ${defVers} versions with AI`}</>}</button> : null}
                              <button type="button" className="btn-ghost sm" disabled={locked} onClick={() => { storyFor.current = a.id; storyInput.current?.click(); }} title="Add other sizes of this ad. Each file goes to the placement that fits its shape."><Smartphone size={13} /> Add sizes</button>
                              {needs.length && a.launch === 'idle' ? <span className="bulk-needs">Needs {needs.join(', ')}</span> : null}
                            </div>
                            <div className="bulk-slots" aria-label="Sizes of this ad">
                              {([['feed', a.main], ['story', a.story], ['wide', a.wide]] as [Slot, BulkAd['main'] | null | undefined][]).map(([sl, it]) => {
                                const mainSlot = slotOf(a.main.ratio);
                                const present = sl === mainSlot ? a.main : it && sl !== mainSlot ? it : null;
                                if (present) return (
                                  <span key={sl} className="bulk-slot on"><Check size={11} /> {SLOT_NAME[sl]} <i>{present.ratio}</i>{sl !== mainSlot && (sl === 'story' || sl === 'wide') ? <button type="button" aria-label={`Remove ${SLOT_NAME[sl]}`} disabled={locked} onClick={() => removeSlot(accountId, a.id, sl as 'story' | 'wide')}><X size={10} /></button> : null}</span>
                                );
                                return (
                                  <button key={sl} type="button" className="bulk-slot add" disabled={locked} onClick={() => { storyFor.current = a.id; storyInput.current?.click(); }}>+ {SLOT_NAME[sl]} <i>{SLOT_HINT[sl]}</i></button>
                                );
                              })}
                            </div>
                            {a.aiNote ? <div className="hint bulk-ai-note">{a.aiNote}</div> : null}
                          </>
                        ) : null}
                        {a.launch === 'launching' ? <div className="hint"><span className="spinner" /> Adding to your ad sets…</div> : null}
                        {a.launch === 'done' ? <div className="notice ok bulk-result"><b>Launched.</b> {a.launchNote}</div> : null}
                        {a.launch === 'failed' ? <div className="notice bad bulk-result"><b>Not launched:</b> {a.launchNote}</div> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}

          {ads.length ? (
            <div className="bulk-bar" role="region" aria-label="Launch">
              <div className="bulk-bar-text">
                {busy
                  ? <><span className="spinner" /> Launching: {run!.finished} of {run!.total} ads processed</>
                  : selected.length
                  ? <><b>{selected.length}</b> {selected.length === 1 ? 'ad' : 'ads'} selected</>
                  : ready.length ? 'Select the ads you want to launch.' : working ? 'Waiting for uploads to finish…' : 'Fill in the text and website of each ad. It can then be selected.'}
              </div>
              <button type="button" className="btn-primary" disabled={!selected.length && !busy} onClick={() => { setLaunchOpen(true); if (!busy) track('bulk_ads_launch_opened', { ads: selected.length }); }}>
                <Rocket size={14} /> {busy ? 'View progress' : 'Choose ad sets and launch'}
              </button>
            </div>
          ) : null}

          {launchOpen ? (
            <LaunchDialog
              accountId={accountId}
              account={account}
              selected={selected}
              pages={pages}
              onPreview={setPreview}
              onClose={() => setLaunchOpen(false)}
            />
          ) : null}
          {preview ? <BulkAdPreview ads={ads} startId={preview} pageName={page?.name || ''} igName={ig?.username ? `@${ig.username}` : ''} accountId={accountId} pageId={pageId} igId={useIg && ig ? ig.id : ''} onClose={() => setPreview(null)} /> : null}
        </>
      )}
      <Toasts items={toasts} onClose={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
      {askSite ? <SiteDialog count={askSite.ids.length} initial={lastSite(accountId) || siteOf(page)} upload={askSite.upload} onUse={applyAskedSite} onSkip={() => setAskSite(null)} /> : null}
      <LegalLinks style={{ marginTop: 48 }} />
    </div>
  );
}

function confirmClear() { return typeof window === 'undefined' ? true : window.confirm('Remove every ad on this page? Their files stay in your Meta ad account.'); }

/** Seconds since the launch started, ticking while it runs, as 0:07. */
function useElapsed(startedAt: number | undefined, running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  if (!startedAt) return '';
  const s = Math.max(0, Math.round(((running ? now : Math.max(now, startedAt)) - startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** One ad in the launch list: its picture, where it is up to, and what happened, with each note on its own line. */
function LaunchRow({ ad }: { ad: BulkAd }) {
  const issues = ad.launchIssues || [];
  const total = ad.launchTotal || 0;
  const done = ad.launchDone || 0;
  const state = ad.launch === 'launching' ? 'adding' : ad.launch === 'done' ? (issues.length ? 'warned' : 'ok') : ad.launch === 'failed' ? 'bad' : 'wait';
  const label = state === 'adding' ? 'Adding' : state === 'ok' ? 'Launched' : state === 'warned' ? 'Launched, with a note' : state === 'bad' ? 'Not launched' : 'Waiting';
  const thumb = ad.main.media?.imageUrl;
  return (
    <li className={`bulk-row ${state}`}>
      <span className="bulk-row-thumb" style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined} />
      <div className="bulk-row-main">
        <div className="bulk-row-top">
          <span className="bulk-r-name" title={ad.name}>{ad.name}</span>
          <span className={`bulk-pill ${state}`}>{state === 'adding' ? <span className="spinner" /> : state === 'ok' || state === 'warned' ? <Check size={11} /> : null}{label}</span>
        </div>
        {state === 'adding' ? (
          <div className="bulk-row-sub">
            {total > 1 ? `Added to ${done} of ${total} ad sets` : 'Creating the ad and adding it to the ad set'}
            {total > 1 ? <span className="bulk-mini"><i style={{ width: `${Math.round((done / total) * 100)}%` }} /></span> : null}
          </div>
        ) : null}
        {state === 'ok' ? <div className="bulk-row-sub">{ad.launchNote}</div> : null}
        {state === 'warned' ? <div className="bulk-row-sub">Added to {ad.launchAdded || 0} of {total} ad sets.</div> : null}
        {issues.length ? <ul className={`bulk-row-notes ${state === 'bad' ? 'bad' : 'warn'}`}>{issues.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
        {state === 'bad' && !issues.length && ad.launchNote ? <ul className="bulk-row-notes bad"><li>{ad.launchNote}</li></ul> : null}
      </div>
    </li>
  );
}

/** The pop-up: pick the ad sets, then the Page and how to start, then launch with live progress. */
function LaunchDialog({ accountId, account, selected, pages, onPreview, onClose }: {
  accountId: string;
  account: { id: string; currency: string };
  selected: BulkAd[];
  pages: { data?: Page[]; loading: boolean; error: string };
  onPreview: (id: string) => void;
  onClose: () => void;
}) {
  const draft = useDraft(accountId);
  const { pageId, useIg, run } = draft;
  const page = pages.data?.find((p) => p.id === pageId);
  const ig = page?.instagram_business_account;
  const [step, setStep] = useState<1 | 2>(1);
  const [targets, setTargets] = useState<LiteAdset[]>([]);
  const [status, setStatus] = useState<'PAUSED' | 'ACTIVE'>('PAUSED');
  const [understood, setUnderstood] = useState(false);
  const started = !!run;
  const running = !!run?.active;
  const finished = started && !running;

  // The ads this dialog opened with: they stay listed while launching, even as launched ones leave the "selected" list.
  const [opened] = useState(() => (run ? draft.ads.filter((a) => a.launch !== 'idle') : selected));
  const liveAds = draft.ads.filter((a) => opened.some((o) => o.id === a.id));
  const count = opened.length;

  // Picking the Page fills the website of the ads that have none.
  useEffect(() => {
    const site = siteOf(page);
    if (!site) return;
    draft.ads.forEach((a) => { if (!a.copy.link.trim()) setCopy(accountId, a.id, { link: site }); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  const problems: string[] = [];
  if (!targets.length) problems.push('Pick at least one ad set.');
  if (!pageId) problems.push('Choose the Facebook Page the ads run as.');
  const canLaunch = step === 2 && !problems.length && !running && !finished && (status === 'PAUSED' || understood);

  const go = () => {
    if (!canLaunch) return;
    track('bulk_ads_launch_clicked', { ads: count, adsets: targets.length, status });
    void launchAds(accountId, { adIds: opened.map((a) => a.id), targets, pageId, igId: useIg && ig ? ig.id : '', status, currency: account.currency })
      .then(() => track('bulk_ads_launch_finished', {}));
  };
  const retry = () => {
    if (!failedNow.length || !targets.length || !pageId) return;
    track('bulk_ads_launch_retry', { ads: failedNow.length, adsets: targets.length });
    void launchAds(accountId, { adIds: failedNow.map((a) => a.id), targets, pageId, igId: useIg && ig ? ig.id : '', status, currency: account.currency });
  };
  const close = () => { if (finished) { patchDraft(accountId, { run: null }); removeLaunched(accountId); } onClose(); };
  const pct = run && run.total ? Math.round((run.finished / run.total) * 100) : 0;
  const failedNow = liveAds.filter((a) => a.launch === 'failed');
  const noted = liveAds.filter((a) => a.launch === 'done' && (a.launchIssues || []).length).length;
  const elapsed = useElapsed(run?.startedAt, running);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Launch ads" onClick={(e) => { if (e.target === e.currentTarget && !running) close(); }}>
      <div className="modal bulk-modal">
        <div className="bulk-modal-head">
          <div>
            <h2 className="section-title" style={{ margin: 0 }}>{finished ? 'Launch finished' : running ? `Launching ${count} ${count === 1 ? 'ad' : 'ads'}` : `Launch ${count} ${count === 1 ? 'ad' : 'ads'}`}</h2>
            {started ? <div className="hint" style={{ margin: '4px 0 0' }}>{targets.length ? `Into ${targets.length} ad ${targets.length === 1 ? 'set' : 'sets'} · ` : ''}{status === 'PAUSED' ? 'created paused' : 'created active'}</div> : null}
            {!started ? (
              <ol className="bulk-steps" aria-label="Steps">
                <li className={step === 1 ? 'on' : 'done'}><span>{step === 1 ? '1' : <Check size={11} />}</span> Ad sets</li>
                <li className={step === 2 ? 'on' : ''}><span>2</span> Review and launch</li>
              </ol>
            ) : null}
          </div>
          <button type="button" className="icon-btn bordered" disabled={running} onClick={close} aria-label="Close"><X size={15} /></button>
        </div>

        <div className="bulk-modal-body">
          {started ? (
            <>
              <div className="bulk-run">
                <div className="bulk-run-top">
                  <div className="bulk-run-count"><b>{run!.finished}</b> of {run!.total} {run!.total === 1 ? 'ad' : 'ads'} added</div>
                  <div className="bulk-chips">
                    <span className="bulk-chip ok">{run!.adsCreated} created</span>
                    {run!.failedAds ? <span className="bulk-chip bad">{run!.failedAds} failed</span> : null}
                    <span className="bulk-time">{elapsed}</span>
                  </div>
                </div>
                <div className={`progress${running && pct === 0 ? ' indeterminate' : ''}`}><i style={{ width: running && pct === 0 ? '30%' : `${pct}%` }} /></div>
                {running ? <div className="hint" style={{ margin: '8px 0 0' }}>Each ad is uploaded, given its creative, then added to every ad set you picked. This can take a minute or two.</div> : null}
              </div>
              {finished ? (
                <div className={`notice ${failedNow.length ? 'warn' : 'ok'}`} style={{ marginTop: 12 }}>
                  <b>{count - failedNow.length} of {count} {count === 1 ? 'ad' : 'ads'} launched{status === 'PAUSED' ? ' (paused)' : ''}.</b>
                  {failedNow.length ? ' The ones that failed are listed below and stay selected: fix them and launch again, or use Retry.' : ' Check them in Ads Manager.'}
                  {noted ? ` ${noted} launched with a note: read it under the ad.` : ''}
                </div>
              ) : null}
              <ul className="bulk-rows">
                {liveAds.map((a) => <LaunchRow key={a.id} ad={a} />)}
              </ul>
            </>
          ) : step === 1 ? (
            <>
              <p className="note">Each of the {count} {count === 1 ? 'ad' : 'ads'} is added to every ad set you tick. Ads go into existing ad sets only; nothing new is created above them.</p>
              <AdsetPicker account={account as never} value={targets} onChange={setTargets} />
            </>
          ) : (
            <>
              <div className="lr">
                <section className="lr-card lr-summary">
                  <div className="lr-eyebrow">What will be created</div>
                  <div className="lr-big"><b>{count * targets.length}</b> {count * targets.length === 1 ? 'ad' : 'ads'}<span> · {count} {count === 1 ? 'ad' : 'ads'} × {targets.length} ad {targets.length === 1 ? 'set' : 'sets'}</span></div>
                  <div className="bulk-recap-ads">
                    {opened.map((a) => (
                      <button key={a.id} type="button" className="bulk-recap-ad" onClick={() => onPreview(a.id)} title="Preview this ad">
                        <span className="bulk-recap-thumb" style={a.main.media?.imageUrl ? { backgroundImage: `url("${a.main.media.imageUrl}")` } : undefined} />
                        <span>{a.name}</span>
                      </button>
                    ))}
                  </div>
                  <div className="lr-into"><span>Into</span>{targets.slice(0, 4).map((t) => <i key={t.id}>{t.name}</i>)}{targets.length > 4 ? <i className="more">+{targets.length - 4} more</i> : null}</div>
                </section>

                <section className="lr-card">
                  <div className="lr-eyebrow">Run the ads as</div>
                  {pages.loading ? <Loading /> : pages.error ? <div className="notice bad">{pages.error}</div> : (
                    <SearchSelect
                      value={pageId}
                      onChange={(v) => patchDraft(accountId, { pageId: v })}
                      ariaLabel="Facebook Page"
                      noun="Pages"
                      placeholder="Select a Page..."
                      searchPlaceholder={`Search ${(pages.data || []).length.toLocaleString('en-IN')} Pages by name or ID`}
                      options={(pages.data || []).map((p) => ({ key: p.id, image: p.picture?.data?.url || '', label: p.name, meta: [p.id, p.instagram_business_account?.username ? `@${p.instagram_business_account.username}` : ''].filter(Boolean).join(' · ') }))}
                    />
                  )}
                  {page ? (
                    <div className="lr-ident">
                      <div className="lr-ident-row"><Avatar src={page.picture?.data?.url} name={page.name} size={36} /><div><b>{page.name}</b><span>Facebook Page · {page.id}</span></div></div>
                      {ig ? (
                        <div className="lr-ident-row ig">
                          <Avatar src={ig.profile_picture_url} name={ig.username || 'Instagram'} size={36} />
                          <div><b>@{ig.username || ig.id}</b><span>{useIg ? 'Instagram placements run as this account' : 'Off: Instagram placements use the Page name'}</span></div>
                          <Toggle checked={useIg} onChange={(v) => patchDraft(accountId, { useIg: v })} label="" />
                        </div>
                      ) : <p className="hint" style={{ margin: '8px 0 0' }}>This Page has no connected Instagram account, so Instagram placements use the Page name.</p>}
                    </div>
                  ) : null}
                </section>

                <section className="lr-card">
                  <div className="lr-eyebrow">Start as</div>
                  <div className="lr-choice" role="radiogroup" aria-label="Start as">
                    <button type="button" role="radio" aria-checked={status === 'PAUSED'} className={status === 'PAUSED' ? 'on' : ''} onClick={() => { setStatus('PAUSED'); setUnderstood(false); }}>
                      <b>Paused <em>recommended</em></b><span>Created paused, so you can check them in Ads Manager first.</span>
                    </button>
                    <button type="button" role="radio" aria-checked={status === 'ACTIVE'} className={`${status === 'ACTIVE' ? 'on ' : ''}live`} onClick={() => { setStatus('ACTIVE'); setUnderstood(false); }}>
                      <b>Active</b><span>Delivers once Meta approves them, if their ad set and campaign are on.</span>
                    </button>
                  </div>
                  {status === 'ACTIVE' ? <label className="confirm-active"><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand these ads can start spending as soon as Meta approves them.</label> : null}
                </section>
              </div>
              {problems.length ? <div className="notice info" style={{ marginTop: 12 }}>{problems.map((p) => <div key={p}>{p}</div>)}</div> : null}
            </>
          )}
        </div>

        <div className="modal-actions">
          {finished ? (
            <>
              {failedNow.length ? <span className="hint" style={{ margin: 0 }}>{failedNow.length} not launched</span> : null}
              {failedNow.length && targets.length ? <button type="button" className="btn-ghost" onClick={retry}>Retry {failedNow.length} failed</button> : null}
              <button type="button" className="btn-primary" onClick={close}>Done</button>
            </>
          ) : running ? (
            <span className="hint" style={{ margin: 0 }}>Keep this page open until it finishes.</span>
          ) : step === 1 ? (
            <>
              <span className="hint" style={{ margin: 0 }}>{targets.length ? `${targets.length} ad ${targets.length === 1 ? 'set' : 'sets'} selected` : 'Tick the ad sets to add the ads to'}</span>
              <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
              <button type="button" className="btn-primary" disabled={!targets.length} onClick={() => setStep(2)}>Next: review</button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" onClick={() => setStep(1)}><ChevronLeft size={14} /> Back</button>
              <button type="button" className="btn-primary" disabled={!canLaunch} onClick={go}>
                {status === 'ACTIVE' ? `Launch ${count} ${count === 1 ? 'ad' : 'ads'} and start spending` : `Launch ${count} ${count === 1 ? 'ad' : 'ads'} paused`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
