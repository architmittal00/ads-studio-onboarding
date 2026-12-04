'use client';
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CTAS } from '@/launch-ad/lib/constants';
import type { BulkAd, Item } from '@/launch-ad/lib/bulk-store';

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
export default function BulkAdPreview({ ads, startId, pageName, igName, onClose }: { ads: BulkAd[]; startId: string; pageName: string; igName: string; onClose: () => void }) {
  const [id, setId] = useState(startId);
  const [tab, setTab] = useState<'FEED' | 'STORIES'>('FEED');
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
  if (!ad) return null;

  const shown = verNo > 0 && ad.extras[verNo - 1] ? ad.extras[verNo - 1] : ad.copy;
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
        <div className="bp-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'FEED'} className={tab === 'FEED' ? 'on' : ''} onClick={() => setTab('FEED')}>Feed</button>
          <button type="button" role="tab" aria-selected={tab === 'STORIES'} className={tab === 'STORIES' ? 'on' : ''} onClick={() => setTab('STORIES')}>Stories and Reels</button>
        </div>
        {ad.extras.length ? (
          <div className="bulk-versions" role="tablist" aria-label="Text versions" style={{ marginBottom: 8 }}>
            {[0, ...ad.extras.map((_, k) => k + 1)].map((n) => <button key={n} type="button" role="tab" aria-selected={verNo === n} className={verNo === n ? 'on' : ''} onClick={() => setVerNo(n)}>Version {n + 1}</button>)}
          </div>
        ) : null}
        {tab === 'FEED' ? (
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
