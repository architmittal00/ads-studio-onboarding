import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/launch-ad/lib/session';
import { graph } from '@/launch-ad/lib/graph';

export const dynamic = 'force-dynamic';

// TEMPORARY PROBE (to be removed): read-only. Which placements can Meta render a preview for, from a creative DESCRIPTION (no ad is created)?
const FORMATS = ['DESKTOP_FEED_STANDARD', 'MOBILE_FEED_STANDARD', 'INSTAGRAM_STANDARD', 'INSTAGRAM_STORY', 'FACEBOOK_STORY_MOBILE', 'INSTAGRAM_REELS', 'FACEBOOK_REELS_MOBILE', 'RIGHT_COLUMN_STANDARD', 'MARKETPLACE_MOBILE', 'INSTAGRAM_EXPLORE_GRID_HOME', 'INSTAGRAM_PROFILE_FEED', 'FACEBOOK_REELS_BANNER', 'INSTREAM_VIDEO_DESKTOP', 'SUGGESTED_VIDEO_MOBILE', 'AUDIENCE_NETWORK_OUTSTREAM_VIDEO', 'WATCH_FEED_MOBILE', 'INSTAGRAM_SEARCH_CHAIN', 'FACEBOOK_SEARCH_RESULTS_MOBILE'];

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
  const { accountId, adName } = await req.json();
  if (!/^act_\d+$/.test(String(accountId))) return NextResponse.json({ error: 'bad input' }, { status: 400 });
  const found: any = await graph.get(`${accountId}/ads`, session.token, { fields: 'id,name,creative{id,object_story_spec,asset_feed_spec,url_tags}', filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: adName }]), limit: 3 });
  const ad = (found.data || [])[0];
  if (!ad) return NextResponse.json({ error: 'ad not found' });
  const creative = { object_story_spec: ad.creative.object_story_spec, asset_feed_spec: ad.creative.asset_feed_spec, ...(ad.creative.url_tags ? { url_tags: ad.creative.url_tags } : {}) };
  const stripIds = (o: any): any => (Array.isArray(o) ? o.map(stripIds) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'id').map(([k, v]) => [k, stripIds(v)])) : o);
  const spec = stripIds(creative);
  const out: Record<string, any> = { ad: ad.name };
  await Promise.all(FORMATS.map(async (f) => {
    try {
      const r: any = await graph.get(`${accountId}/generatepreviews`, session.token, { creative: JSON.stringify(spec), ad_format: f });
      const body = String(r?.data?.[0]?.body || '');
      out[f] = { ok: !!body, len: body.length, src: (body.match(/src="([^"]{0,90})/) || [])[1] || null, width: (body.match(/width="(\d+)"/) || [])[1] || null, height: (body.match(/height="(\d+)"/) || [])[1] || null };
    } catch (e: any) { out[f] = { ok: false, error: String(e?.meta?.userMessage || e?.message || e).slice(0, 160) }; }
  }));
  return NextResponse.json(out);
}
