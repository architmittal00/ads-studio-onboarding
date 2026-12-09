'use client';
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiPost, errorText } from '@/launch-ad/lib/client-api';
import { PREVIEW_PLACEMENTS, type PreviewFrame } from '@/launch-ad/lib/previews';
import { CTAS } from '@/launch-ad/lib/constants';
import { formFor, type BulkAd, type Item } from '@/launch-ad/lib/bulk-store';

const RATIO_CSS: Record<string, string> = { '1:1': '1 / 1', '4:5': '4 / 5', '9:16': '9 / 16', '16:9': '16 / 9' };

/** An image, or a video that plays when this session still has the file (otherwise its first frame with a play mark). */
function Media({ item, fit = 'cover' }: { item: Item; fit?: 'cover' | 'contain' }) {
  const m = item.media;
  if (item.localUrl) return <video className="bp-media" src={item.localUrl} poster={m?.imageUrl || undefined} controls playsInline muted preload="metadata" style={{ objectFit: fit }} />;
  return (
    <div className="bp-media bp-still" style={m?.imageUrl ? { backgroundImage: `url("${m.imageUrl}")`, backgroundSize: fit } : undefined}>
      {item.isVideo ? <span className="bp-play"><Play size={22} fill="currentColor" /></span> : null}
      {!m?.imageUrl ? <span className="spinner" /> : null}
    </div>
  );
}

/** How one ad looks in the Feed and in Stories and Reels, with its own text. Steps through the ads it is given. */
type Drawn = { state: 'loading' } | { state: 'ok'; frame: PreviewFrame } | { state: 'error'; why: string };

/** Meta's own preview of the ad in one placement, drawn from the creative a launch would create. */
function MetaFrame({ drawn }: { drawn: Drawn }) {
  if (drawn.state === 'loading') return <div className="bp-meta-wait"><span className="spinner" /><span>Asking Meta to draw this placement…</span></div>;
  if (drawn.state === 'error') return null;
  const { src, width, height } = drawn.frame;
  const k = Math.min(1, 410 / width);
  return (
    <div className="bp-meta" style={{ width: width * k, height: height * k }}>
      <iframe title="Meta ad preview" src={src} width={width} height={height} scrolling="no" style={{ transform: `scale(${k})`, transformOrigin: '0 0' }} />
    </div>
  );
}

export default function BulkAdPreview({ ads, startId, pageName, igName, accountId, pageId, igId, onClose }: { ads: BulkAd[]; startId: string; pageName: string; igName: string; accountId: string; pageId: string; igId: string; onClose: () => void }) {
  const [id, setId] = useState(startId);
  const [place, setPlace] = useState('fb-feed');
  const cache = useRef(new Map<string, Drawn>());
  const [, redraw] = useState(0);
  const [verNo, setVerNo] = useState(0);
  useEffect(() => { setVerNo(0); }, [id]);
  const i = Math.max(0, ads.findIndex((a) => a.id === id));
  const ad = ads[i];
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && i < ads.length - 1) setId(ads[i + 1].id);
      if (e.key === 'ArrowLeft' && i > 0) setId(ads[i - 1].id);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [i, ads, onClose]);
  const shown = ad && verNo > 0 && ad.extras[verNo - 1] ? ad.extras[verNo - 1] : ad?.copy;
  const placement = PREVIEW_PLACEMENTS.find((x) => x.key === place) || PREVIEW_PLACEMENTS[0];
  const tab: 'FEED' | 'STORIES' = /story|reels/.test(place) ? 'STORIES' : 'FEED';
  // What Meta is asked to draw: this ad as a launch would create it, showing the text version being looked at.
  const form = useMemo(() => {
    if (!ad?.main.media) return null;
    const f = formFor(ad, pageId, igId);
    return { ...f, ad: { ...f.ad, message: shown!.message, headline: shown!.headline, description: shown!.description, extraTexts: [] } };
  }, [ad, shown, pageId, igId]);
  const key = form ? `${JSON.stringify(form.ad)}|${placement.format}` : '';
  const drawn: Drawn | undefined = key ? cache.current.get(key) ?? { state: 'loading' } : { state: 'error', why: 'Upload still in progress' };
  useEffect(() => {
    if (!form || !key || cache.current.has(key)) return;
    cache.current.set(key, { state: 'loading' });
    redraw((n) => n + 1);
    apiPost<PreviewFrame>('preview', { accountId, form, format: placement.format })
      .then((frame) => cache.current.set(key, { state: 'ok', frame }))
      .catch((e) => cache.current.set(key, { state: 'error', why: errorText(e) }))
      .finally(() => redraw((n) => n + 1));
  }, [key, form, accountId, placement.format]);
  if (!ad) return null;

  const c = { ...ad.copy, message: shown.message, headline: shown.headline, description: shown.description };
  const cta = CTAS.find((x) => x.key === c.cta)?.label || 'Shop now';
  const domain = c.link.replace(/^https?:\/\//, '').split('/')[0].toUpperCase() || 'YOURSTORE.COM';
  const storyItem = ad.story || ad.main;
  const storyIsOwn = !!ad.story;
  const feedRatio = ad.main.ratio === '9:16' ? '4:5' : ad.main.ratio;

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Ad preview" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal bp-modal">
        <div className="bp-bar">
          <div className="bp-title"><b>{ad.name || 'Untitled ad'}</b><span className="hint" style={{ margin: 0 }}>{i + 1} of {ads.length}</span></div>
          <div className="bp-nav">
            <button type="button" className="icon-btn bordered" disabled={i === 0} onClick={() => { setId(ads[i - 1].id); setVerNo(0); }} aria-label="Previous ad"><ChevronLeft size={15} /></button>
            <button type="button" className="icon-btn bordered" disabled={i === ads.length - 1} onClick={() => { setId(ads[i + 1].id); setVerNo(0); }} aria-label="Next ad"><ChevronRight size={15} /></button>
            <button type="button" className="icon-btn bordered" onClick={onClose} aria-label="Close preview"><X size={15} /></button>
          </div>
        </div>
        <div className="bp-places" role="tablist" aria-label="Placement">
          {(['Facebook', 'Instagram'] as const).map((g) => (
            <div key={g} className="bp-group"><span>{g}</span>
              {PREVIEW_PLACEMENTS.filter((x) => x.group === g).map((x) => <button key={x.key} type="button" role="tab" aria-selected={place === x.key} className={place === x.key ? 'on' : ''} onClick={() => setPlace(x.key)}>{x.label}</button>)}
            </div>
          ))}
        </div>
        {ad.extras.length ? (
          <div className="bulk-versions" role="tablist" aria-label="Text versions" style={{ marginBottom: 8 }}>
            {[0, ...ad.extras.map((_, k) => k + 1)].map((n) => <button key={n} type="button" role="tab" aria-selected={verNo === n} className={verNo === n ? 'on' : ''} onClick={() => setVerNo(n)}>Version {n + 1}</button>)}
          </div>
        ) : null}
        {drawn?.state === 'ok' || drawn?.state === 'loading' ? (
          <div className="bp-meta-box">
            <MetaFrame drawn={drawn} />
            <p className="hint">{drawn.state === 'ok' ? `${placement.group} ${placement.label}, drawn by Meta from the ad exactly as it will be created.` : ''}</p>
          </div>
        ) : null}
        {drawn?.state === 'error' && form ? <p className="hint bp-meta-err">Meta couldn’t draw this placement ({drawn.why}). Here is an approximation instead.</p> : null}
        {drawn?.state === 'ok' || drawn?.state === 'loading' ? null : tab === 'FEED' ? (
          <div className="preview bp-feed">
            <div className="preview-head"><div className="pg">{(pageName || 'P').slice(0, 1)}</div><div><div className="n">{pageName || 'Your Page'}</div><div className="s">Sponsored</div></div></div>
            <div className="preview-text">{c.message || 'Primary text'}</div>
            <div className="p-card single">
              <div className="bp-frame" style={{ aspectRatio: RATIO_CSS[feedRatio] }}><Media item={ad.main} fit={ad.main.ratio === '9:16' ? 'cover' : 'contain'} /></div>
              <div className="body">
                <div style={{ minWidth: 0 }}><div className="ds">{domain}</div><div className="h">{c.headline || 'Headline'}</div>{c.description ? <div className="hint" style={{ margin: 0 }}>{c.description}</div> : null}</div>
                <span className="cta">{cta}</span>
              </div>
            </div>
            {ad.main.ratio === '9:16' ? <p className="hint">This is a vertical file, so Feed crops it to 4:5. Add a square or 4:5 file as the main one for the best Feed look.</p> : null}
          </div>
        ) : (
          <div className="bp-story">
            <div className="bp-phone" style={{ aspectRatio: '9 / 16' }}>
              <Media item={storyItem} fit="cover" />
              <div className="bp-story-top"><div className="pg">{(igName || pageName || 'P').slice(0, 1)}</div><div><b>{igName || pageName || 'Your Page'}</b><span>Sponsored</span></div></div>
              <div className="bp-story-bottom">
                {c.message ? <div className="bp-story-text">{c.message.length > 110 ? `${c.message.slice(0, 110)}…` : c.message}</div> : null}
                <span className="bp-story-cta">{cta}</span>
              </div>
            </div>
            <p className="hint">{storyIsOwn ? 'Your Stories and Reels file.' : `No separate Stories and Reels file: Meta fits your ${ad.main.ratio} ${ad.main.isVideo ? 'video' : 'image'} into the vertical space. Add a 9:16 version on the ad for the best look.`}</p>
          </div>
        )}
      </div>
    </div>
  );
}
