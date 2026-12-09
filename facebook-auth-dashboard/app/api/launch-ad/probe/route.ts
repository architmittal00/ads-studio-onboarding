import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/launch-ad/lib/session';
import { graph } from '@/launch-ad/lib/graph';

export const dynamic = 'force-dynamic';

// TEMPORARY PROBE (to be removed): validate-only, nothing is created. Reads an existing ad made by Bulk Launch (two media + placement rules) and asks Meta, at AD level
// (where the placement-format check lives), whether candidate rule shapes would be accepted.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Not logged in' }, { status: 401 });
  const { accountId, adName } = await req.json();
  if (!/^act_\d+$/.test(String(accountId))) return NextResponse.json({ error: 'bad input' }, { status: 400 });
  const found: any = await graph.get(`${accountId}/ads`, session.token, { fields: 'id,name,adset_id,creative{id,object_story_spec,asset_feed_spec,url_tags}', filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: adName }]), limit: 5 });
  const ad = (found.data || [])[0];
  if (!ad) return NextResponse.json({ error: 'ad not found', found });
  const oss = ad.creative.object_story_spec; const afs = ad.creative.asset_feed_spec;
  const rules: any[] = afs.asset_customization_rules || [];
  const stripIds = (r: any) => { const o = { ...r }; for (const k of Object.keys(o)) if (/_label$/.test(k)) o[k] = { name: o[k].name }; return o; };
  const original = rules.map(stripIds);
  const storyRule = original.find((r) => r.customization_spec?.facebook_positions?.includes('story')) || original[0];
  const baseRule = original.find((r) => r !== storyRule) || original[1];
  const labelKeys = Object.keys(baseRule).filter((k) => /_label$/.test(k));
  const keep: any = Object.fromEntries(labelKeys.map((k) => [k, baseRule[k]]));
  const withBase = (spec: any) => [{ ...storyRule }, { customization_spec: spec, ...keep, priority: 2 }];
  const feedPositions = { publisher_platforms: ['facebook', 'instagram', 'threads'], facebook_positions: ['feed', 'instream_video', 'marketplace', 'facebook_reels_overlay', 'profile_feed', 'notification', 'video_feeds', 'search'], instagram_positions: ['stream', 'explore_home', 'explore', 'profile_feed', 'ig_search'], threads_positions: ['threads_stream'] };
  const shapes: Record<string, any[]> = {
    A_as_created: original,
    B_base_age_only: withBase({ age_min: 13, age_max: 65 }),
    C_base_explicit_feed_positions: withBase(feedPositions),
    D_base_explicit_positions_plus_age: withBase({ ...feedPositions, age_min: 13, age_max: 65 }),
  };
  const out: Record<string, any> = { original_rules: original.map((r) => ({ spec: r.customization_spec, labels: Object.keys(r).filter((k) => /_label$/.test(k)), priority: r.priority })) };
  for (const [name, rs] of Object.entries(shapes)) {
    const feed = { ...afs, asset_customization_rules: rs };
    try { out[name] = { ok: true, r: await graph.post(`${accountId}/ads`, session.token, { name: `probe ${name}`, adset_id: ad.adset_id, status: 'PAUSED', creative: { object_story_spec: oss, asset_feed_spec: feed }, execution_options: ['validate_only'] }) }; }
    catch (e: any) { out[name] = { ok: false, error: String(e?.meta?.userMessage || e?.message || e).slice(0, 300) }; }
  }
  return NextResponse.json(out);
}
