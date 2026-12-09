import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/launch-ad/lib/session';
import { graph } from '@/launch-ad/lib/graph';
import { placementCreativeParams } from '@/launch-ad/lib/launch';

export const dynamic = 'force-dynamic';

// TEMPORARY PROBE (to be removed): validate-only, nothing is created. Builds the REAL placement creative for a few text combinations and asks Meta if it would accept it.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
  const { accountId, pageId, igId, videos, link } = await req.json();
  if (!/^act_\d+$/.test(String(accountId)) || !pageId || !Array.isArray(videos) || videos.length < 2) return NextResponse.json({ error: 'bad input' }, { status: 400 });
  const [main, story] = videos;
  const form = (heads: boolean, descs: boolean): any => ({
    ad: { kind: 'UPLOAD', name: 'Probe', message: 'Text 1', headline: 'Head 1', description: descs ? 'Desc 1' : '', extraTexts: [2, 3].map((n) => ({ message: `Text ${n}`, headline: heads ? `Head ${n}` : 'Head 1', description: descs ? `Desc ${n}` : '' })), ratio: '1:1', storyRatio: '9:16', videoId: main.video_id, imageHash: 'unused', storyVideoId: story.video_id, storyImageHash: 'unused', link, cta: 'SHOP_NOW', pageId, instagramUserId: igId, urlTags: {} },
    adset: { name: 'Set', placement: 'AUTO', platforms: [] },
  });
  const fix = (params: any) => { const f = params.asset_feed_spec; f.videos = f.videos.map((v: any, i: number) => { const { thumbnail_hash, ...rest } = v; return { ...rest, thumbnail_url: videos[i === 0 ? 0 : 1].thumbnail_url }; }); return params; };
  const cases: Record<string, any> = {
    V1_current_3_texts_3_heads_3_descs: fix(placementCreativeParams(form(true, true), true)),
    V2_current_3_texts_same_head_same_desc: fix(placementCreativeParams(form(false, false), true)),
    V3_3_texts_3_heads_no_desc: fix(placementCreativeParams(form(true, false), true)),
    V4_3_texts_1_head_3_descs: fix(placementCreativeParams(form(false, true), true)),
  };
  const out: Record<string, any> = {};
  for (const [name, params] of Object.entries(cases)) {
    const f = params.asset_feed_spec;
    out[name] = { rules: f.asset_customization_rules.map((r: any) => Object.keys(r).join(',')), bodies: f.bodies.length, titles: (f.titles || []).length, descriptions: (f.descriptions || []).length };
    try { out[name].result = await graph.post(`${accountId}/adcreatives`, session.token, { ...params, execution_options: ['validate_only'] }); }
    catch (e: any) { out[name].error = String(e?.meta?.userMessage || e?.message || e).slice(0, 260); }
  }
  return NextResponse.json(out);
}
