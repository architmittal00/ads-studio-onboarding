'use client';
import { Check, Copy as CopyIcon, FolderOpen, RefreshCw, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAiStatus } from '@/launch-ad/lib/ai-client';
import type { CopyResult } from '@/launch-ad/lib/ai-types';
import { COPY_LIMITS } from '@/launch-ad/lib/ai-types';
import { apiGet, apiPost, errorText } from '@/launch-ad/lib/client-api';
import { CTAS } from '@/launch-ad/lib/constants';
import { adFirstForm } from '@/launch-ad/lib/form';
import { driveConfigured, pickManyFromDrive } from '@/launch-ad/lib/google-drive';
import { useAsync, useLaunchAccounts } from '@/launch-ad/lib/hooks';
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, type Ratio, type UploadedMedia, closestRatio, refuseFile, uploadMedia } from '@/launch-ad/lib/media-upload';
import type { AdsetLite, FormState, LaunchResult } from '@/launch-ad/lib/types';
import { track } from '@/lib/analytics';
import DestinationTree, { type Destination } from './DestinationTree';
import PageHeader, { AccountNotices, AdAccountPill } from './PageHeader';
import LegalLinks from './LegalLinks';
import { Field, Loading, SearchSelect, Segmented, Select, TextInput, Toggle } from './ui';

interface Page { id: string; name: string; website?: string; instagram_business_account?: { id: string; username?: string } }
type Copy = { message: string; headline: string; description: string; link: string; cta: string };
const EMPTY_ALL = { message: '', headline: '', description: '', link: '', cta: '' };

/** One uploaded file and the ad it becomes: its own text, website and button. "Fill every ad" writes the same values into all of them. */
interface Row {
  id: string;
  file: File;
  name: string;
  phase: 'uploading' | 'processing' | 'ready' | 'error';
  progress: number;
  error: string;
  media: UploadedMedia | null;
  ratio: Ratio;
  copy: Copy;
  ai: 'idle' | 'writing';
  aiNote: string;
  launch: 'idle' | 'launching' | 'done' | 'failed';
  launchNote: string;
}

const DRIVE_TYPES = 'image/jpeg,image/png,video/mp4,video/quicktime';
const ADSETS_PER_CALL = 8; // one launch call adds an ad to each ad set one after another; a call has about a minute

/** Runs `fn` over `items`, `size` at a time. */
async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const item = items[next++]; await fn(item); }
  }));
}

const stem = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const validUrl = (u: string) => /^https?:\/\/\S+\.\S+/.test(u.trim());
let rowSeq = 0;
const siteOf = (p?: Page): string => {
  const first = (p?.website || '').split(/[\s,]+/).find(Boolean) || '';
  return first ? (/^https?:\/\//i.test(first) ? first : `https://${first}`) : '';
};

/** Bulk Launch Ads: upload many images and videos, write the text, add each one as an ad to the chosen existing ad sets. */
export default function BulkLaunchApp() {
  const accounts = useLaunchAccounts();
  const [accountId, setAccountId] = useState('');
  const account = useMemo(() => accounts.data?.find((a) => a.id === accountId), [accounts.data, accountId]);
  useEffect(() => { if (accounts.data?.length && !accountId) setAccountId(accounts.data[0].id); }, [accounts.data, accountId]);

  const ai = useAiStatus();
  const pages = useAsync<Page[]>('pages', () => apiGet('pages'));

  const [dest, setDest] = useState<Destination | null>(null);
  const targets: AdsetLite[] = dest?.kind === 'ADSET' ? dest.adsets : [];

  const [pageId, setPageId] = useState('');
  const [useIg, setUseIg] = useState(true);
  const [offer, setOffer] = useState('');
  // The "fill every ad" panel: closed until asked for; only the boxes filled in are applied.
  const [allOpen, setAllOpen] = useState(false);
  const [all, setAll] = useState(EMPTY_ALL);
  const [appliedNote, setAppliedNote] = useState('');
  const page = pages.data?.find((p) => p.id === pageId);
  const ig = page?.instagram_business_account;

  // Choosing the Page fills the website of every ad that has none with the Page's own.
  useEffect(() => {
    const site = siteOf(page);
    if (!site) return;
    setRows((all) => all.map((r) => (r.copy.link ? r : { ...r, copy: { ...r.copy, link: site } })));
  }, [page]);

  const [rows, setRows] = useState<Row[]>([]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const patch = (id: string, p: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const [notes, setNotes] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [drive, setDrive] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const [status, setStatus] = useState<'PAUSED' | 'ACTIVE'>('PAUSED');
  const [understood, setUnderstood] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [summary, setSummary] = useState<{ ads: number; failed: number } | null>(null);

  // What was uploaded belongs to one ad account (image hashes and video ids do), so switching clears the list.
  const changeAccount = (id: string) => {
    if (id === accountId) return;
    setAccountId(id); setDest(null); setSummary(null);
    if (rowsRef.current.length) setNotes(['Switched ad account: the files were cleared, because uploads belong to one ad account.']);
    setRows([]);
  };

  // ── Uploading ──
  const uploadRow = async (row: Row, acct: string) => {
    patch(row.id, { phase: 'uploading', progress: 0, error: '' });
    try {
      const m = await uploadMedia(row.file, acct, (p) => patch(row.id, { progress: p }));
      patch(row.id, { media: m, ratio: closestRatio(m.w, m.h), phase: m.videoStatus === 'processing' ? 'processing' : 'ready', progress: 1 });
    } catch (e) {
      patch(row.id, { phase: 'error', error: errorText(e) });
    }
  };

  const addFiles = (files: File[]) => {
    if (!account || !files.length) return;
    const fresh: Row[] = [];
    const refused: string[] = [];
    for (const f of files) {
      const why = refuseFile(f);
      if (why) { refused.push(`${f.name}: ${why}`); continue; }
      fresh.push({ id: `r${++rowSeq}`, file: f, name: stem(f.name), phase: 'uploading', progress: 0, error: '', media: null, ratio: '1:1', copy: { ...EMPTY_ALL, cta: 'SHOP_NOW', link: siteOf(page) }, ai: 'idle', aiNote: '', launch: 'idle', launchNote: '' });
    }
    setNotes(refused);
    setSummary(null);
    if (!fresh.length) return;
    setRows((all) => [...all, ...fresh]);
    track('bulk_ads_files_added', { count: fresh.length });
    void pool(fresh, 3, (r) => uploadRow(r, account.id));
  };

  const fromDrive = async () => {
    if (!account) return;
    setDrive('Opening Google Drive…');
    try {
      const { refused } = await pickManyFromDrive(
        DRIVE_TYPES,
        (d) => (/^video\//.test(d.mimeType) ? (d.sizeBytes > MAX_VIDEO_BYTES ? 'Video must be under 1 GB.' : null) : d.sizeBytes > MAX_IMAGE_BYTES * 4 ? 'Image is too large.' : null),
        (f) => addFiles([f]),
        (frac, name, i, n) => setDrive(`Fetching ${i} of ${n}: ${name} ${Math.round(frac * 100)}%`),
      );
      setNotes(refused.map((r) => `${r.name}: ${r.reason}`));
    } catch (e) {
      setNotes([errorText(e)]);
    } finally {
      setDrive(null);
    }
  };

  // Meta processes each uploaded video before an ad can use it: check every few seconds until each is ready.
  const processingKey = rows.filter((r) => r.phase === 'processing').map((r) => `${r.id}:${r.media?.videoId}`).join(',');
  useEffect(() => {
    if (!processingKey) return;
    let stop = false;
    const tick = async () => {
      for (const r of rowsRef.current.filter((x) => x.phase === 'processing' && x.media?.videoId)) {
        try {
          const s = await apiGet<{ status: string }>('video-status', { video: r.media!.videoId });
          if (stop) return;
          if (s.status === 'ready') patch(r.id, { phase: 'ready' });
          else if (s.status === 'error') patch(r.id, { phase: 'error', error: 'Meta couldn’t process this video. Remove it and upload a different file.' });
        } catch { /* try again on the next round */ }
      }
    };
    const t = setInterval(tick, 4000);
    tick();
    return () => { stop = true; clearInterval(t); };
  }, [processingKey]);

  // ── Text ──
  const setCopy = (id: string, k: keyof Copy, v: string) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, copy: { ...r.copy, [k]: v } } : r)));
  // Writes the filled-in boxes into every ad that is not already launched.
  const applyToAll = () => {
    const fields = (Object.keys(all) as (keyof Copy)[]).filter((k) => all[k].trim());
    if (!fields.length) return;
    const targetsOf = rowsRef.current.filter((r) => r.launch !== 'done');
    setRows((rs) => rs.map((r) => (r.launch === 'done' ? r : { ...r, copy: { ...r.copy, ...Object.fromEntries(fields.map((k) => [k, all[k]])) } })));
    setAppliedNote(`Applied to ${targetsOf.length} ${targetsOf.length === 1 ? 'ad' : 'ads'}.`);
    track('bulk_ads_apply_to_all', { ads: targetsOf.length, fields: fields.length });
    setAll(EMPTY_ALL); setAllOpen(false);
  };

  const writeWithAi = async (row: Row) => {
    const m = row.media;
    if (!m || !account) return;
    patch(row.id, { ai: 'writing', aiNote: '' });
    try {
      const r = await apiPost<CopyResult>('ai-copy', {
        accountId: account.id, kind: m.videoId ? 'VIDEO' : 'IMAGE', imageHash: m.imageHash, videoId: m.videoId,
        pageName: page?.name || '', link: row.copy.link.trim(), cta: CTAS.find((c) => c.key === row.copy.cta)?.label || '', language: 'EN', offer,
        draft: { message: row.copy.message, headline: row.copy.headline, description: row.copy.description },
      });
      patch(row.id, { ai: 'idle', copy: { ...row.copy, message: r.copy.primary_text, headline: r.copy.headline, description: r.copy.description }, aiNote: r.copy.warnings?.length ? r.copy.warnings.join(' ') : '' });
    } catch (e) {
      patch(row.id, { ai: 'idle', aiNote: errorText(e) });
    }
  };
  const writeAll = () => {
    const ready = rowsRef.current.filter((r) => r.phase === 'ready' && r.launch !== 'done');
    track('bulk_ads_ai_write_all', { count: ready.length });
    void pool(ready, 2, writeWithAi);
  };

  // ── Launching ──
  const formFor = (r: Row): FormState => {
    const f = adFirstForm();
    const m = r.media!;
    const c = r.copy;
    return {
      ...f,
      ad: {
        ...f.ad, kind: 'UPLOAD', name: r.name.trim(), pageId, instagramUserId: useIg && ig ? ig.id : '',
        imageHash: m.imageHash, imageName: m.imageName, videoId: m.videoId, videoStatus: m.videoId ? 'ready' : '',
        ratio: r.ratio, message: c.message, headline: c.headline, description: c.description, cta: c.cta, link: c.link.trim(),
      },
    };
  };

  const launchable = rows.filter((r) => r.phase === 'ready' && r.launch !== 'done');
  const waiting = rows.filter((r) => r.phase === 'uploading' || r.phase === 'processing').length;
  const failedUploads = rows.filter((r) => r.phase === 'error').length;
  // What the ads themselves still need. The ad sets (and Page) are only asked for once this is empty.
  const adProblems: string[] = [];
  if (!rows.length) adProblems.push('Add some images or videos.');
  else if (waiting) adProblems.push(`${waiting} ${waiting === 1 ? 'file is' : 'files are'} still uploading or processing.`);
  else if (!launchable.length) adProblems.push(rows.some((r) => r.launch === 'done') ? 'Every ad has been launched. Add more files to continue.' : 'No file is ready to launch.');
  const noText = launchable.filter((r) => !r.copy.message.trim());
  if (noText.length) adProblems.push(`${noText.length} ${noText.length === 1 ? 'ad has' : 'ads have'} no primary text (${noText.slice(0, 3).map((r) => r.name || r.file.name).join(', ')}${noText.length > 3 ? '…' : ''}).`);
  const badLink = launchable.filter((r) => !validUrl(r.copy.link));
  if (badLink.length) adProblems.push(`${badLink.length} ${badLink.length === 1 ? 'ad needs' : 'ads need'} a website URL that starts with https:// (${badLink.slice(0, 3).map((r) => r.name || r.file.name).join(', ')}${badLink.length > 3 ? '…' : ''}).`);
  const noName = launchable.filter((r) => !r.name.trim());
  if (noName.length) adProblems.push(`${noName.length} ${noName.length === 1 ? 'ad has' : 'ads have'} no name.`);
  const problems: string[] = [...adProblems];
  if (!targets.length) problems.push('Pick at least one ad set.');
  if (!pageId) problems.push('Choose the Facebook Page the ads run as.');
  // The ad sets and the launch button show up once every ad is ready (and stay once an ad set is picked or a launch has started).
  const showLaunch = adProblems.length === 0 || targets.length > 0 || launching || rows.some((r) => r.launch !== 'idle');

  const launchOne = async (r: Row): Promise<{ ok: boolean }> => {
    patch(r.id, { launch: 'launching', launchNote: '' });
    const chunks: AdsetLite[][] = [];
    for (let i = 0; i < targets.length; i += ADSETS_PER_CALL) chunks.push(targets.slice(i, i + ADSETS_PER_CALL));
    let added = 0;
    const issues: string[] = [];
    for (const chunk of chunks) {
      try {
        const res = await apiPost<LaunchResult>('launch', { accountId: account!.id, currency: account!.currency, mode: 'AD_ONLY', status, form: formFor(r), targetAdset: chunk[0], targetAdsets: chunk });
        added += res.created.ads.length;
        for (const f of res.failures || []) issues.push(`${f.adset}: ${f.error.userMessage || f.error.message}`);
        if (!res.ok && res.error) issues.push(res.error.userMessage || res.error.message);
      } catch (e) {
        issues.push(errorText(e));
      }
    }
    const ok = added > 0;
    patch(r.id, { launch: ok ? 'done' : 'failed', launchNote: issues.length ? issues.join(' · ') : `Added to ${targets.length} ad ${targets.length === 1 ? 'set' : 'sets'}` });
    return { ok };
  };

  const launchAll = async () => {
    if (!account || problems.length || launching) return;
    setLaunching(true); setSummary(null);
    const batch = launchable;
    track('bulk_ads_launch_clicked', { ads: batch.length, adsets: targets.length, status });
    let ok = 0;
    await pool(batch, 2, async (r) => { if ((await launchOne(r)).ok) ok += 1; });
    setSummary({ ads: ok, failed: batch.length - ok });
    track('bulk_ads_launch_finished', { ok, failed: batch.length - ok });
    setLaunching(false);
  };

  const clearAll = () => { setRows([]); setSummary(null); setNotes([]); };
  const aiOn = !!ai?.enabled;
  const busy = launching;

  return (
    <div className="content wide">
      <PageHeader title="Bulk Launch Ads" sub="Upload many images and videos, write the text, and add each one as an ad to your existing ad sets.">
        <AdAccountPill accounts={accounts} value={accountId} onChange={changeAccount} />
      </PageHeader>
      <AccountNotices accounts={accounts} />

      {!account ? null : (
        <>
          <h2 className="section-title">1 · Images and videos</h2>
          <input ref={input} type="file" multiple accept="image/jpeg,image/png,video/mp4,video/quicktime" style={{ display: 'none' }} onChange={(e) => { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
          <div
            className={`bulk-drop ${over ? 'over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(Array.from(e.dataTransfer.files || [])); }}
          >
            <span className="drop-icon"><Upload size={20} strokeWidth={1.8} /></span>
            <div className="drop-text">
              <b>Drag in as many files as you like</b>
              <span className="hint" style={{ margin: 0 }}>Each file becomes one ad, named after the file, with its own text, button and website. Images: JPG or PNG (bigger ones are made smaller automatically). Videos: MP4 or MOV up to 1 GB.</span>
            </div>
            <div className="drop-actions">
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} /> From your computer</button>
              {driveConfigured() ? (
                <button type="button" className="btn-ghost" disabled={busy || drive !== null} onClick={fromDrive}>
                  <FolderOpen size={14} /> {drive ?? 'From Google Drive'}
                </button>
              ) : null}
            </div>
          </div>
          {notes.length ? (
            <div className="notice warn" style={{ marginTop: 10 }}>
              {notes.map((n) => <div key={n}>{n}</div>)}
              <button type="button" className="btn-link" onClick={() => setNotes([])}>Dismiss</button>
            </div>
          ) : null}

          {rows.length ? (
            <div className="bulk-head">
              <span><b>{rows.length}</b> {rows.length === 1 ? 'file' : 'files'}{waiting ? ` · ${waiting} still working` : ''}{failedUploads ? ` · ${failedUploads} failed` : ''}</span>
              <span className="bulk-head-actions">
                <button type="button" className="btn-ghost sm" disabled={busy} aria-expanded={allOpen} onClick={() => { setAllOpen(!allOpen); setAppliedNote(''); }}><CopyIcon size={13} /> Fill the same details in every ad</button>
                {aiOn ? <button type="button" className="btn-ghost sm" disabled={busy || !launchable.length || launchable.some((r) => r.ai === 'writing')} onClick={writeAll}><Sparkles size={13} /> Write text with AI for all {launchable.length}</button> : null}
                <button type="button" className="btn-ghost sm" disabled={busy} onClick={clearAll}><X size={13} /> Clear all</button>
              </span>
            </div>
          ) : null}

          {appliedNote ? <div className="notice ok" style={{ marginBottom: 10 }}>{appliedNote} You can still change any single ad.</div> : null}
          {allOpen && rows.length ? (
            <div className="card bulk-all">
              <p className="note">Only the boxes you fill in are written, and they replace what each ad has now. Leave a box empty to keep each ad&apos;s own.</p>
              <Field label="Primary text">
                <textarea className="input" rows={3} maxLength={COPY_LIMITS.primary * 2} value={all.message} onChange={(e) => setAll({ ...all, message: e.target.value })} placeholder="The text above the image or video" />
              </Field>
              <div className="row field">
                <Field label="Headline"><TextInput value={all.headline} onChange={(e) => setAll({ ...all, headline: e.target.value })} placeholder="Short and clear" /></Field>
                <Field label="Description"><TextInput value={all.description} onChange={(e) => setAll({ ...all, description: e.target.value })} placeholder="Optional" /></Field>
              </div>
              <div className="row field">
                <Field label="Call to action"><Select value={all.cta} onChange={(v) => setAll({ ...all, cta: v })} options={CTAS} placeholder="Leave each ad's own" /></Field>
                <Field label="Website URL"><TextInput value={all.link} onChange={(e) => setAll({ ...all, link: e.target.value })} placeholder="https://yourstore.com" /></Field>
              </div>
              <div className="bulk-actions">
                <button type="button" className="btn-primary sm" disabled={!Object.values(all).some((v) => v.trim())} onClick={applyToAll}>Apply to {rows.filter((r) => r.launch !== 'done').length} ads</button>
                <button type="button" className="btn-link" onClick={() => { setAllOpen(false); setAll(EMPTY_ALL); }}>Cancel</button>
              </div>
            </div>
          ) : null}
          {aiOn && rows.length ? (
            <Field label="Offer or details for the AI (optional)" hint="The AI writes each ad’s text from its image or video. It only mentions an offer if you write it here.">
              <TextInput value={offer} onChange={(e) => setOffer(e.target.value)} placeholder="e.g. Free shipping on prepaid orders" />
            </Field>
          ) : null}

          <div className="bulk-list">
            {rows.map((r) => {
              const c = r.copy;
              const m = r.media;
              const locked = busy || r.launch === 'launching' || r.launch === 'done';
              return (
                <div key={r.id} className={`bulk-row ${r.launch}`}>
                  <div className="bulk-thumb" style={m?.imageUrl ? { backgroundImage: `url("${m.imageUrl}")` } : undefined}>
                    {!m ? <span className="spinner" /> : null}
                    {m?.videoId ? <span className="bulk-vid">Video</span> : null}
                  </div>
                  <div className="bulk-body">
                    <div className="bulk-top">
                      <TextInput value={r.name} disabled={locked} onChange={(e) => patch(r.id, { name: e.target.value })} aria-label="Ad name" placeholder="Ad name" />
                      <Select value={r.ratio} disabled={locked || !m} onChange={(v) => patch(r.id, { ratio: v as Ratio })} ariaLabel="Size" options={(['1:1', '4:5', '9:16', '16:9'] as Ratio[]).map((x) => ({ key: x, label: x }))} />
                      <button type="button" className="icon-btn bordered" disabled={locked} onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))} title="Remove" aria-label={`Remove ${r.name}`}><Trash2 size={14} /></button>
                    </div>
                    <div className="hint bulk-state">
                      {r.phase === 'uploading' ? <>Uploading to Meta…{r.file.type.startsWith('video/') ? ` ${Math.round(r.progress * 100)}%` : ''}</>
                        : r.phase === 'processing' ? <>Meta is processing the video…</>
                        : r.phase === 'error' ? <span className="bulk-bad">{r.error}</span>
                        : <span className="ok-line"><Check size={12} /> Ready · {kb(r.file.size)}{m && m.w ? ` · ${m.w} × ${m.h}` : ''}{m?.resized ? ' · made smaller to fit' : ''}</span>}
                      {r.phase === 'error' ? <> <button type="button" className="btn-link" disabled={busy} onClick={() => uploadRow(r, account.id)}><RefreshCw size={11} /> Try again</button></> : null}
                    </div>
                    {r.phase === 'uploading' && r.file.type.startsWith('video/') ? <div className="progress"><i style={{ width: `${Math.round(r.progress * 100)}%` }} /></div> : null}
                    {r.phase === 'ready' || r.phase === 'processing' ? (
                      <>
                        <textarea className="input" rows={2} disabled={locked} value={c.message} onChange={(e) => setCopy(r.id, 'message', e.target.value)} placeholder="Primary text" aria-label="Primary text" />
                        <div className="row bulk-two">
                          <TextInput value={c.headline} disabled={locked} onChange={(e) => setCopy(r.id, 'headline', e.target.value)} placeholder="Headline" aria-label="Headline" />
                          <TextInput value={c.description} disabled={locked} onChange={(e) => setCopy(r.id, 'description', e.target.value)} placeholder="Description" aria-label="Description" />
                        </div>
                        <div className="bulk-link">
                          <Select value={c.cta} disabled={locked} onChange={(v) => setCopy(r.id, 'cta', v)} ariaLabel="Call to action" options={CTAS} />
                          <TextInput value={c.link} disabled={locked} onChange={(e) => setCopy(r.id, 'link', e.target.value)} placeholder="https://yourstore.com" aria-label="Website URL" />
                        </div>
                        <div className="bulk-actions">
                          {aiOn ? <button type="button" className="btn-ghost sm" disabled={locked || r.phase !== 'ready' || r.ai === 'writing'} onClick={() => writeWithAi(r)}>{r.ai === 'writing' ? <><span className="spinner" /> Writing…</> : <><Sparkles size={13} /> Write with AI</>}</button> : null}
                        </div>
                        {r.aiNote ? <div className="hint bulk-ai-note">{r.aiNote}</div> : null}
                      </>
                    ) : null}
                    {r.launch === 'launching' ? <div className="hint"><span className="spinner" /> Adding to your ad sets…</div> : null}
                    {r.launch === 'done' ? <div className="notice ok bulk-result"><b>Launched.</b> {r.launchNote}</div> : null}
                    {r.launch === 'failed' ? <div className="notice bad bulk-result"><b>Not launched:</b> {r.launchNote}</div> : null}
                  </div>
                </div>
              );
            })}
          </div>

          {rows.length && !showLaunch ? (
            <div className="notice info" style={{ marginTop: 16 }}>
              <b>Next you&apos;ll choose the ad sets.</b> That step appears once every ad is ready:
              {adProblems.map((p) => <div key={p}>{p}</div>)}
            </div>
          ) : null}
          {showLaunch ? (
            <>
            <h2 className="section-title">2 · Ad sets</h2>
            <p className="note">Every ad above is added to each ad set you tick. Ads are created in existing ad sets only; nothing new is created above them.</p>
            <DestinationTree account={account} fit={{ isCatalog: false, catalogId: '' }} value={dest} onChange={setDest} adsetsOnly />

            <h2 className="section-title">3 · Launch</h2>
            <div className="card">
              <Field label="Run the ads as (Facebook Page)">
                {pages.loading ? <Loading /> : pages.error ? <div className="notice bad">{pages.error}</div> : (
                  <SearchSelect
                    value={pageId}
                    onChange={setPageId}
                    ariaLabel="Facebook Page"
                    noun="Pages"
                    placeholder="Select a Page..."
                    searchPlaceholder={`Search ${(pages.data || []).length.toLocaleString('en-IN')} Pages by name or ID`}
                    options={(pages.data || []).map((p) => ({ key: p.id, label: p.name, meta: [p.id, p.instagram_business_account?.username ? `@${p.instagram_business_account.username}` : ''].filter(Boolean).join(' · ') }))}
                  />
                )}
              </Field>
              {page ? (
                <Field>
                  {ig ? (
                    <Toggle checked={useIg} onChange={setUseIg} label={<>Run on Instagram as <span className="strong">@{ig.username || ig.id}</span></>} />
                  ) : (
                    <p className="hint" style={{ margin: 0 }}>This Page has no connected Instagram account, so Instagram placements use the Page name.</p>
                  )}
                </Field>
              ) : null}
              <div className="field">
                <span className="label">Start as</span>
                <Segmented value={status} onChange={(v) => { setStatus(v); setUnderstood(false); }} options={[{ key: 'PAUSED', label: 'Paused' }, { key: 'ACTIVE', label: 'Active' }]} />
                <div className="hint">{status === 'PAUSED' ? 'The ads are created paused, so you can check them in Ads Manager first.' : 'The ads deliver once Meta approves them, if their ad set and campaign are active.'}</div>
                {status === 'ACTIVE' ? (
                  <label className="confirm-active"><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand these ads can start spending as soon as Meta approves them.</label>
                ) : null}
              </div>
              {problems.length ? <div className="notice info" style={{ marginTop: 12 }}>{problems.map((p) => <div key={p}>{p}</div>)}</div> : (
                <div className="hint" style={{ marginTop: 12 }}>
                  {launchable.length} {launchable.length === 1 ? 'ad' : 'ads'} × {targets.length} ad {targets.length === 1 ? 'set' : 'sets'} = <b>{launchable.length * targets.length}</b> ads will be created{failedUploads ? ` (${failedUploads} failed ${failedUploads === 1 ? 'upload is' : 'uploads are'} skipped)` : ''}.
                </div>
              )}
              {summary ? (
                <div className={`notice ${summary.failed ? 'warn' : 'ok'}`} style={{ marginTop: 12 }}>
                  <b>{summary.ads} {summary.ads === 1 ? 'ad' : 'ads'} launched{summary.failed ? `, ${summary.failed} not launched` : ''}.</b>
                  {summary.failed ? ' The ones that failed show why above; fix them and press the button again to launch only those.' : ' Check them in Ads Manager.'}
                </div>
              ) : null}
              <div className="modal-actions">
                <button type="button" className="btn-primary" onClick={launchAll} disabled={busy || problems.length > 0 || (status === 'ACTIVE' && !understood)}>
                  {busy ? <><span className="spinner" style={{ borderTopColor: '#fff' }} /> Launching…</> : status === 'ACTIVE' ? `Launch ${launchable.length} ${launchable.length === 1 ? 'ad' : 'ads'} and start spending` : `Launch ${launchable.length} ${launchable.length === 1 ? 'ad' : 'ads'} paused`}
                </button>
              </div>
            </div>
            </>
          ) : null}
        </>
      )}
      <LegalLinks style={{ marginTop: 48 }} />
    </div>
  );
}
