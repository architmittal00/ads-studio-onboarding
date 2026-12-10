import { applyDetailedTargeting } from '@/lib/detailedTargeting';
import 'server-only';
import { ATTRIBUTION, BID_STRATEGIES, buildUrlTags, catalogAudienceSpec, goalDef, toMinorUnits } from './constants';
import { ALL_FB_POSITIONS, ALL_IG_POSITIONS } from './positions';
import { buildContext } from './form';
import { graph, GraphError } from './graph';
import type { FlowContext, FormState, LaunchRequest, LaunchResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */

const uniqueById = <T extends { id: string | number }>(list: T[]): T[] => list.filter((x, i) => list.findIndex((y) => String(y.id) === String(x.id)) === i);

/** Custom audiences, their exclusions and Advantage detailed targeting from the form. `merge` adds to a saved audience's own. */
function addAudienceOptions(t: any, a: FormState['adset'], merge: boolean) {
  const ids = (list: { id: string }[]) => list.map((x) => ({ id: x.id }));
  if (a.customAudiences.length) t.custom_audiences = uniqueById([...(merge ? t.custom_audiences || [] : []), ...ids(a.customAudiences)]);
  if (a.excludedAudiences.length) t.excluded_custom_audiences = uniqueById([...(merge ? t.excluded_custom_audiences || [] : []), ...ids(a.excludedAudiences)]);
  // Meta already applies it for the Value and Landing page views goals, and may reject it there.
  if (a.expandInterests && a.goal !== 'VALUE' && a.goal !== 'LANDING_PAGE_VIEWS') t.targeting_optimization = 'expansion_all';
}

function geo(form: FormState) {
  const g: any = {};
  const countries = form.adset.locations.filter((l) => l.type === 'country').map((l) => l.key);
  const regions = form.adset.locations.filter((l) => l.type === 'region').map((l) => ({ key: l.key }));
  const cities = form.adset.locations.filter((l) => l.type === 'city').map((l) => ({ key: l.key }));
  if (countries.length) g.countries = countries;
  if (regions.length) g.regions = regions;
  if (cities.length) g.cities = cities;
  return g;
}

export function buildTargeting(form: FormState, ctx: FlowContext, saved?: any): any {
  const a = form.adset;
  let t: any;

  if (ctx.isCatalog && a.catalogAudience !== 'BROAD') {
    const day = 86400;
    const ca = catalogAudienceSpec(a);
    const spec: any = {
      product_set_id: ca.sourceSetId,
      inclusions: ca.events.map((e) => ({ retention_seconds: a.retargetDays * day, rule: { event: { eq: e } } })),
    };
    if (ca.exclude) {
      spec.exclusions = [{ retention_seconds: ca.excludeDays * day, rule: { event: { eq: 'Purchase' } } }];
    }
    t = { geo_locations: geo(form), age_min: a.ageMin, age_max: a.ageMax, product_audience_specs: [spec], targeting_automation: { advantage_audience: 0 } };
    if (a.gender !== 'ALL') t.genders = [a.gender === 'MALE' ? 1 : 2];
    if (a.locales.length) t.locales = a.locales.map((l) => l.key);
  } else if (a.audienceType === 'SAVED' && saved) {
    t = { ...saved };
    if (!t.targeting_automation) t.targeting_automation = { advantage_audience: 0 };
    // What was added next to the saved audience joins it: custom audiences, and interests into its first detailed targeting group.
    addAudienceOptions(t, a, true);
    if (a.interests.length) applyDetailedTargeting(t, a.interests, { mergeInto: true });
  } else {
    t = {};
    t.geo_locations = geo(form);
    t.age_min = a.ageMin;
    if (a.audienceType === 'ADVANTAGE') {
      // Advantage+ audience. Controls: location, minimum age, languages.
      // Audience suggestion (optional): age range, gender, detailed targeting.
      t.targeting_automation = { advantage_audience: 1 };
      if (a.ageMax < 65) t.age_range = [a.ageMin, a.ageMax];
      if (a.gender !== 'ALL') t.genders = [a.gender === 'MALE' ? 1 : 2];
      if (a.interests.length) applyDetailedTargeting(t, a.interests);
      addAudienceOptions(t, a, false);
    } else {
      t.age_max = a.ageMax;
      if (a.gender !== 'ALL') t.genders = [a.gender === 'MALE' ? 1 : 2];
      if (a.audienceType === 'INTEREST') {
        if (a.interests.length) applyDetailedTargeting(t, a.interests);
        t.targeting_automation = { advantage_audience: 0 };
        addAudienceOptions(t, a, false);
      }
    }
    if (a.locales.length) t.locales = a.locales.map((l) => l.key);
  }

  if (a.placement === 'MANUAL') {
    t.publisher_platforms = a.platforms;
    // Every position ticked = Meta's default of all of them, so nothing is sent.
    if (a.platforms.includes('facebook') && a.fbPositions.length && a.fbPositions.length < ALL_FB_POSITIONS.length) t.facebook_positions = a.fbPositions;
    if (a.platforms.includes('instagram') && a.igPositions.length && a.igPositions.length < ALL_IG_POSITIONS.length) t.instagram_positions = a.igPositions;
  }
  if (a.devices === 'MOBILE') {
    t.device_platforms = ['mobile'];
    if (a.os.length) t.user_os = a.os;
  } else if (a.devices === 'DESKTOP') {
    t.device_platforms = ['desktop'];
  }
  return t;
}

export function campaignParams(form: FormState, ctx: FlowContext, currency: string) {
  const c = form.campaign;
  const p: any = {
    name: c.name.trim(),
    objective: ctx.objective,
    status: 'PAUSED',
    special_ad_categories: [],
  };
  if (ctx.adsetBudget) {
    // Ad set budgets: Meta requires this flag on campaigns without a campaign budget.
    p.is_adset_budget_sharing_enabled = false;
  } else {
    // Advantage+ campaign budget
    p.bid_strategy = c.bidStrategy;
    const amount = toMinorUnits(form.budget.amount, currency);
    if (form.budget.type === 'DAILY') p.daily_budget = amount; else p.lifetime_budget = amount;
  }
  if (ctx.isCatalog) p.promoted_object = { product_catalog_id: c.catalogId };
  return p;
}

export function adsetParams(form: FormState, ctx: FlowContext, currency: string, campaignId: string, targeting: any) {
  const a = form.adset;
  const goal = goalDef(ctx.objective, ctx.isCatalog, a.goal);
  if (!goal) throw new GraphError({ message: `Performance goal "${a.goal}" isn't available for this campaign objective.` });
  const p: any = {
    name: a.name.trim(),
    campaign_id: campaignId,
    status: 'PAUSED',
    billing_event: 'IMPRESSIONS',
    optimization_goal: goal.optimization,
    targeting,
    start_time: a.startTime ? new Date(a.startTime).toISOString() : new Date(Date.now() + 60_000).toISOString(),
  };

  if (ctx.isCatalog) {
    p.promoted_object = { product_set_id: a.productSetId };
    if (goal.optimization !== 'LINK_CLICKS') p.promoted_object.custom_event_type = goal.fixedEvent || a.event || 'PURCHASE';
  } else if (goal.pixel) {
    p.promoted_object = { pixel_id: a.pixelId, custom_event_type: goal.fixedEvent || a.event };
  }
  // Catalog ad sets send people to the website explicitly; left empty, Meta may default to the app.
  if (ctx.isCatalog) p.destination_type = 'WEBSITE';
  else if (goal.destination) p.destination_type = goal.destination;
  if (goal.attribution) p.attribution_spec = (ATTRIBUTION.find((x) => x.key === a.attribution) || ATTRIBUTION[0]).spec;

  if (ctx.adsetBudget) {
    const amount = toMinorUnits(form.budget.amount, currency);
    if (form.budget.type === 'DAILY') p.daily_budget = amount; else p.lifetime_budget = amount;
    p.bid_strategy = ctx.needsCampaign ? form.campaign.bidStrategy : 'LOWEST_COST_WITHOUT_CAP';
  }
  if (form.budget.endDate) p.end_time = new Date(form.budget.endDate).toISOString();

  if (ctx.needsCampaign) {
    const bid = BID_STRATEGIES.find((b) => b.key === form.campaign.bidStrategy);
    if (bid?.needs === 'bid') p.bid_amount = toMinorUnits(form.campaign.bidAmount, currency);
    if (bid?.needs === 'roas') p.bid_constraints = { roas_average_floor: Math.round(parseFloat(form.campaign.roasFloor) * 10000) };
  }
  return p;
}

export function creativeParams(form: FormState) {
  const ad = form.ad;
  const template: any = {
    message: ad.message,
    name: ad.headline,
    description: ad.description || undefined,
    link: ad.link.trim(),
    call_to_action: { type: ad.cta },
  };
  if (ad.format === 'SINGLE') template.force_single_link = true;
  else template.multi_share_end_card = ad.endCard;
  // Multiple images per product, animated inside each carousel card.
  if (ad.format === 'CAROUSEL' && ad.media === 'SLIDESHOW') template.format_option = 'carousel_slideshows';
  const story: any = { page_id: ad.pageId, template_data: template };
  if (ad.instagramUserId) story.instagram_user_id = ad.instagramUserId;
  const urlTags = buildUrlTags(ad.urlTags || {});
  return {
    name: `${ad.name.trim() || form.adset.name.trim()} - Catalog creative`,
    product_set_id: form.adset.productSetId,
    object_story_spec: story,
    // Destination: website only, or the app via the catalog's deep links with the website as backup.
    applink_treatment: ad.destination === 'APP_WEB' ? 'deeplink_with_web_fallback' : 'web_only',
    ...(urlTags ? { url_tags: urlTags } : {}),
    // Show product videos from the catalog where products have them.
    ...(ad.media === 'VIDEO' ? { degrees_of_freedom_spec: { creative_features_spec: { media_type_automation: { enroll_status: 'OPT_IN' } } } } : {}),
  };
}

/** Normal (non-catalog) ad creative: uploaded image, or an existing Facebook / Instagram post. */
export function standardCreativeParams(form: FormState) {
  const ad = form.ad;
  const urlTags = buildUrlTags(ad.urlTags || {});
  const name = `${ad.name.trim() || form.adset.name.trim()} - Creative`;
  if (ad.kind === 'POST' && ad.postSource === 'FACEBOOK') {
    return { name, object_story_id: ad.postId, ...(urlTags ? { url_tags: urlTags } : {}) };
  }
  if (ad.kind === 'POST') {
    return {
      name,
      object_id: ad.pageId,
      instagram_user_id: ad.instagramUserId,
      source_instagram_media_id: ad.postId,
      ...(urlTags ? { url_tags: urlTags } : {}),
    };
  }
  if (ad.videoId) {
    // Video ad: Meta needs a thumbnail (taken from a frame of the video and uploaded as an image).
    const video: any = {
      video_id: ad.videoId,
      image_hash: ad.imageHash,
      message: ad.message,
      call_to_action: { type: ad.cta, value: { link: ad.link.trim() } },
    };
    if (ad.headline.trim()) video.title = ad.headline;
    if (ad.description.trim()) video.link_description = ad.description;
    const story: any = { page_id: ad.pageId, video_data: video };
    if (ad.instagramUserId) story.instagram_user_id = ad.instagramUserId;
    return { name, object_story_spec: story, ...(urlTags ? { url_tags: urlTags } : {}) };
  }
  const link: any = {
    image_hash: ad.imageHash,
    link: ad.link.trim(),
    message: ad.message,
    call_to_action: { type: ad.cta, value: { link: ad.link.trim() } },
  };
  if (ad.headline.trim()) link.name = ad.headline;
  if (ad.description.trim()) link.description = ad.description;
  const story: any = { page_id: ad.pageId, link_data: link };
  if (ad.instagramUserId) story.instagram_user_id = ad.instagramUserId;
  return { name, object_story_spec: story, ...(urlTags ? { url_tags: urlTags } : {}) };
}

/** The ad has its own image or video for Stories and Reels (on top of the main one). */
export function hasStoryMedia(ad: FormState['ad']): boolean {
  return ad.kind === 'UPLOAD' && (!!ad.storyVideoId || !!ad.storyImageHash);
}
/** The ad has its own image or video for the right column and search (16:9). */
export const hasWideMedia = (ad: FormState['ad']): boolean => ad.kind === 'UPLOAD' && (!!ad.wideVideoId || !!ad.wideImageHash);
/** Any size beyond the main one: the creative then carries per-placement media. */
export const hasPlacementMedia = (ad: FormState['ad']): boolean => hasStoryMedia(ad) || hasWideMedia(ad);

/**
 * Image / video ad with separate media for Stories and Reels (Meta's "placement asset customization"): the page and
 * all the copy go in asset_feed_spec, each media carries a label, and one rule sends the Stories / Reels media to
 * those placements while a second, lower-priority rule shows the main media everywhere else.
 */
/** The text versions of an ad: the main one first, then the extra ones that have a primary text. */
export function textVersions(ad: FormState['ad']): { message: string; headline: string; description: string }[] {
  // Extra versions are English; an ad whose text is in another language uses that language's single text.
  const extra = !ad.copyLang || ad.copyLang === 'EN' ? (ad.extraTexts || []).filter((t) => t.message.trim()) : [];
  const all = [{ message: ad.message, headline: ad.headline, description: ad.description }, ...extra];
  return all.filter((t, i) => all.findIndex((x) => x.message.trim() === t.message.trim()) === i);
}
export const hasVariants = (ad: FormState['ad']) => ad.kind === 'UPLOAD' && textVersions(ad).length > 1;

/** Meta's lists of alternatives: each distinct non-empty text once. */
function textLists(ad: FormState['ad'], withVariants: boolean) {
  const v = withVariants ? textVersions(ad) : [{ message: ad.message, headline: ad.headline, description: ad.description }];
  const uniq = (xs: string[]) => xs.map((x) => x.trim()).filter((x, i, a) => x && a.indexOf(x) === i).map((text) => ({ text }));
  return { bodies: uniq(v.map((t) => t.message)), titles: uniq(v.map((t) => t.headline)), descriptions: uniq(v.map((t) => t.description)) };
}

/**
 * One image or video with several text versions, written the way Meta itself stores "multiple text options" on an ordinary
 * ad (read from such an ad in a real account): the image or video, button and link stay in object_story_spec, and the
 * asset feed carries only the lists of texts, optimization_type DEGREES_OF_FREEDOM. (Putting the media inside the asset feed
 * instead was refused by Meta as an invalid parameter.) Meta then tries the combinations and favours what works.
 */
export function variantCreativeParams(form: FormState) {
  const ad = form.ad;
  const urlTags = buildUrlTags(ad.urlTags || {});
  const t = textLists(ad, true);
  const link = ad.link.trim();
  const story: any = { page_id: ad.pageId };
  if (ad.instagramUserId) story.instagram_user_id = ad.instagramUserId;
  if (ad.videoId) story.video_data = { video_id: ad.videoId, image_hash: ad.imageHash, call_to_action: { type: ad.cta, value: { link } } };
  else story.link_data = { image_hash: ad.imageHash, link, call_to_action: { type: ad.cta, value: { link } } };
  const feed: any = { bodies: t.bodies, optimization_type: 'DEGREES_OF_FREEDOM' };
  if (t.titles.length) feed.titles = t.titles;
  if (t.descriptions.length) feed.descriptions = t.descriptions;
  return { name: `${ad.name.trim() || form.adset.name.trim()} - Creative`, object_story_spec: story, asset_feed_spec: feed, ...(urlTags ? { url_tags: urlTags } : {}) };
}

/** More than one description in the ad's text versions (they cannot go with separate Stories / Reels media). */
export const extraDescriptionsDropped = (form: FormState) => textLists(form.ad, true).descriptions.length > 1;

export function placementCreativeParams(form: FormState, withVariants = true) {
  const ad = form.ad;
  const urlTags = buildUrlTags(ad.urlTags || {});
  const MAIN = 'main_media';
  const STORY = 'stories_reels_media';
  const images: any[] = [];
  const videos: any[] = [];
  const addMedia = (video: string, hash: string, label: string) => {
    if (video) videos.push({ video_id: video, thumbnail_hash: hash, adlabels: [{ name: label }] });
    else images.push({ hash, adlabels: [{ name: label }] });
  };
  // The vertical 9:16 media goes to Stories and Reels, the other one to every other placement. Normally the first
  // size is the "everything else" one and the second is vertical; if the first is vertical it is the other way round.
  // A third size (16:9) goes to the right column and search.
  const haveStory = hasStoryMedia(ad);
  const haveWide = hasWideMedia(ad);
  const firstIsStory = haveStory && ad.ratio === '9:16' && ad.storyRatio !== '9:16';
  const first = { video: ad.videoId, hash: ad.imageHash };
  const second = { video: ad.storyVideoId, hash: ad.storyImageHash };
  const storyMedia = haveStory ? (firstIsStory ? first : second) : null;
  const baseMedia = haveStory ? (firstIsStory ? second : first) : first;
  const wideMedia = haveWide ? { video: ad.wideVideoId || '', hash: ad.wideImageHash || '' } : null;
  const WIDE = 'right_column_media';
  addMedia(baseMedia.video, baseMedia.hash, MAIN);
  if (storyMedia) addMedia(storyMedia.video, storyMedia.hash, STORY);
  if (wideMedia) addMedia(wideMedia.video, wideMedia.hash, WIDE);
  const labelOf = (video: string, name: string) => (video ? { video_label: { name } } : { image_label: { name } });

  const a = form.adset;
  const platforms = a.placement === 'MANUAL' && a.platforms.length ? a.platforms : ['facebook', 'instagram', 'audience_network', 'messenger'];
  const storySpec: any = { publisher_platforms: platforms.filter((p) => p === 'facebook' || p === 'instagram') };
  // The right column and search results (Facebook), and Instagram search: where a wide (16:9) image or video fits
  const wideSpec: any = { publisher_platforms: platforms.filter((p) => p === 'facebook' || p === 'instagram') };
  if (wideSpec.publisher_platforms.includes('facebook')) wideSpec.facebook_positions = ['right_hand_column', 'search'];
  if (wideSpec.publisher_platforms.includes('instagram')) wideSpec.instagram_positions = ['ig_search'];
  if (storySpec.publisher_platforms.includes('facebook')) storySpec.facebook_positions = ['story', 'facebook_reels'];
  if (storySpec.publisher_platforms.includes('instagram')) storySpec.instagram_positions = ['story', 'reels'];

  // Several versions of a text (primary text, headline, description) go with the per-placement media like this: every version carries the SAME
  // label and both placement rules name that label (body_label / title_label / description_label). Without the label Meta refuses the creative
  // ("Multiple bodies assets cannot be applied to rule no. 1"); checked with Meta's validate-only mode on a real account.
  const lists = textLists(ad, withVariants);
  const shared = (items: { text: string }[], name: string) => (items.length > 1 ? items.map((x) => ({ ...x, adlabels: [{ name }] })) : items);
  const bodyLabel = lists.bodies.length > 1 ? { body_label: { name: 'text_versions' } } : {};
  const titleLabel = lists.titles.length > 1 ? { title_label: { name: 'headline_versions' } } : {};
  // Several DESCRIPTIONS are refused by Meta whenever placement rules exist (checked in validate-only mode: bodies and headlines are fine, descriptions are not,
  // with or without a label), so only the first description is used here; the launch result says so.
  const textLabels = { ...bodyLabel, ...titleLabel };
  const feed: any = {
    ...(images.length ? { images } : {}),
    ...(videos.length ? { videos } : {}),
    bodies: shared(lists.bodies, 'text_versions'),
    link_urls: [{ website_url: ad.link.trim() }],
    call_to_action_types: [ad.cta],
    ad_formats: [images.length && videos.length ? 'AUTOMATIC_FORMAT' : videos.length ? 'SINGLE_VIDEO' : 'SINGLE_IMAGE'],
    asset_customization_rules: [
      ...(storyMedia ? [{ customization_spec: storySpec, ...labelOf(storyMedia.video, STORY), ...textLabels, priority: 1 }] : []),
      ...(wideMedia ? [{ customization_spec: wideSpec, ...labelOf(wideMedia.video, WIDE), ...textLabels, priority: storyMedia ? 2 : 1 }] : []),
      // The catch-all rule has NO placement list, only an age range (what Ads Manager itself writes). With publisher_platforms and no positions Meta
      // matched no placement to it: Ads Manager then said "Your ad won't deliver to 16 placements" (every one except Stories and Reels).
      { customization_spec: { age_min: 13, age_max: 65 }, ...labelOf(baseMedia.video, MAIN), ...textLabels, priority: 1 + (storyMedia ? 1 : 0) + (wideMedia ? 1 : 0) },
    ],
  };
  if (lists.titles.length) feed.titles = shared(lists.titles, 'headline_versions');
  if (lists.descriptions.length) feed.descriptions = lists.descriptions.slice(0, 1);
  const story: any = { page_id: ad.pageId };
  if (ad.instagramUserId) story.instagram_user_id = ad.instagramUserId;
  const name = `${ad.name.trim() || form.adset.name.trim()} - Creative`;
  return { name, object_story_spec: story, asset_feed_spec: feed, ...(urlTags ? { url_tags: urlTags } : {}) };
}

/** The creative exactly as a launch would create it, without a name: what Meta is asked to draw a preview from. */
export function previewCreative(form: FormState) {
  const ad = form.ad;
  const made: any = hasPlacementMedia(ad) ? placementCreativeParams(form) : hasVariants(ad) ? variantCreativeParams(form) : standardCreativeParams(form);
  const { name: _name, ...creative } = made;
  return creative;
}

/**
 * Creates the image / video / post creative. With separate Stories / Reels media it first tries the per-placement
 * creative; if Meta rejects that, the ad is still created from the main media alone and the result says so.
 */
async function createStandardCreative(act: string, token: string, form: FormState, result: LaunchResult): Promise<{ id: string }> {
  const separate = hasPlacementMedia(form.ad);
  const several = hasVariants(form.ad);
  const reason = (e: unknown) => String(e instanceof GraphError ? e.meta.userMessage || e.meta.message : (e as Error).message).slice(0, 300);
  if (separate || several) {
    try {
      const made = await graph.post<{ id: string }>(`${act}/adcreatives`, token, separate ? placementCreativeParams(form) : variantCreativeParams(form));
      if (separate && several && extraDescriptionsDropped(form)) result.warning = "Meta doesn't take several descriptions together with separate Stories / Reels media, so this ad uses the first description. All the text versions and headlines are kept.";
      return made;
    } catch (e) {
      const why = reason(e);
      // Several text versions together with separate Stories / Reels media: if that was refused, keep the media and drop the extra versions.
      if (separate && several) {
        try {
          const kept = await graph.post<{ id: string }>(`${act}/adcreatives`, token, placementCreativeParams(form, false));
          result.warning = `Meta didn't accept several text versions (${why}), so this ad uses the first version only. You can add the others in Ads Manager.`;
          return kept;
        } catch { /* the media itself is the problem: fall through to the main media alone */ }
      }
      result.warning = separate
        ? `Meta didn't accept separate media for Stories and Reels (${why}), so this ad uses your main image or video in every placement. You can add the Stories / Reels version in Ads Manager.`
        : `Meta didn't accept several text versions (${why}), so this ad uses the first version only. You can add the others in Ads Manager.`;
    }
  }
  return graph.post<{ id: string }>(`${act}/adcreatives`, token, standardCreativeParams(form));
}

/** Ad-level website-event tracking (Ads Manager: Tracking → Website events) for the dataset (pixel). */
function tracking(pixelId?: string) {
  return pixelId ? { tracking_specs: [{ 'action.type': ['offsite_conversion'], fb_pixel: [pixelId] }] } : {};
}

export async function launch(req: LaunchRequest, token: string): Promise<LaunchResult> {
  const { accountId, currency, mode, form } = req;
  const act = accountId.startsWith('act_') ? accountId : `act_${accountId}`;
  const ctx = buildContext(mode, form, req.existingCampaign);
  const result: LaunchResult = { ok: false, created: { ads: [] }, activated: false };

  // Reverse journey: add the ad built first to one or several existing ad sets.
  if (mode === 'AD_ONLY') {
    const targets = req.targetAdsets?.length ? req.targetAdsets : req.targetAdset ? [req.targetAdset] : [];
    const isCatalogAd = form.ad.kind === 'CATALOG';
    if (!targets.length) {
      result.step = 'creative';
      result.error = { message: 'No ad set selected.' };
      return result;
    }
    const failures: NonNullable<LaunchResult['failures']> = [];
    const addedAdsets: { id: string; name: string }[] = [];
    // A normal ad's creative doesn't depend on the ad set, so it is made once and shared; a catalog ad's depends on
    // the ad set's product set, so it is made per ad set.
    let sharedCreative: Promise<{ id: string }> | null = null;
    const addTo = async (target: (typeof targets)[number]) => {
      // A dynamic creative ad set takes one ad only (and its own kind of creative): don't ask Meta for a second one.
      if (target.is_dynamic_creative) {
        failures.push({ adset: target.name, step: 'ad', error: { message: 'This is a dynamic creative ad set, which takes one ad only, so the ad was not added.' } });
        return;
      }
      let step = 'creative';
      try {
        let creative: { id: string };
        if (isCatalogAd) {
          const targetSet = target.promoted_object?.product_set_id;
          creative = await graph.post<{ id: string }>(`${act}/adcreatives`, token, creativeParams({ ...form, adset: { ...form.adset, productSetId: targetSet || form.adset.productSetId } }));
        } else {
          const pending = (sharedCreative ||= createStandardCreative(act, token, form, result));
          try { creative = await pending; } catch (e) { if (sharedCreative === pending) sharedCreative = null; throw e; }
        }
        result.created.creative ||= { id: creative.id };
        step = 'ad';
        const adName = form.ad.name.trim() || `${target.name} - ${isCatalogAd ? 'Catalog ad' : 'Ad'}`;
        const ad = await graph.post<{ id: string }>(`${act}/ads`, token, { name: adName, adset_id: target.id, creative: { creative_id: creative.id }, status: 'PAUSED', ...tracking(form.adset.pixelId || target.promoted_object?.pixel_id) });
        result.created.ads.push({ id: ad.id, name: adName });
        addedAdsets.push({ id: target.id, name: target.name });
        if (req.status === 'ACTIVE') {
          step = 'activate';
          await graph.post(ad.id, token, { status: 'ACTIVE' });
          result.activated = true;
        }
      } catch (e) {
        failures.push({ adset: target.name, step, error: e instanceof GraphError ? e.meta : { message: (e as Error).message } });
      }
    };
    // Ad sets are independent of each other: a few at a time (the first one makes the shared creative the others wait for).
    let nextTarget = 0;
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (nextTarget < targets.length) await addTo(targets[nextTarget++]);
    }));
    if (addedAdsets.length) {
      result.created.adset = addedAdsets[0];
      if (targets.length > 1) result.created.adsets = addedAdsets;
    }
    if (failures.length) result.failures = failures;
    // Something was created: the launch went through (failures, if any, are listed). Nothing created: it failed.
    result.ok = result.created.ads.length > 0;
    if (!result.ok) {
      result.step = failures[0]?.step;
      result.error = failures[0]?.error;
    }
    return result;
  }

  let step = 'campaign';

  try {
    // 1. Campaign (always created paused; activated at the end so nothing spends on a half-built launch)
    let campaignId = req.existingCampaign?.id || '';
    if (ctx.needsCampaign) {
      const res = await graph.post<{ id: string }>(`${act}/campaigns`, token, campaignParams(form, ctx, currency));
      campaignId = res.id;
      result.created.campaign = { id: res.id, name: form.campaign.name.trim() };
    }
    if (!campaignId) throw new GraphError({ message: 'No campaign selected.' });

    // 2. Ad set
    step = 'adset';
    let saved: any;
    const usesAudience = !ctx.isCatalog || form.adset.catalogAudience === 'BROAD';
    if (usesAudience && form.adset.audienceType === 'SAVED') {
      const s = await graph.get<{ targeting: any }>(form.adset.savedAudienceId, token, { fields: 'targeting' });
      saved = s.targeting;
    }
    const targeting = buildTargeting(form, ctx, saved);
    const adset = await graph.post<{ id: string }>(`${act}/adsets`, token, adsetParams(form, ctx, currency, campaignId, targeting));
    result.created.adset = { id: adset.id, name: form.adset.name.trim() };

    // 3. The ad: a catalog template, or a normal ad from an uploaded image / video or an existing post
    if (ctx.needsAd || ctx.needsStandardAd) {
      step = 'creative';
      const creative = ctx.needsAd ? await graph.post<{ id: string }>(`${act}/adcreatives`, token, creativeParams(form)) : await createStandardCreative(act, token, form, result);
      result.created.creative = { id: creative.id };
      step = 'ad';
      const adName = form.ad.name.trim() || `${form.adset.name.trim()} - ${ctx.needsAd ? 'Catalog ad' : 'Ad'}`;
      const ad = await graph.post<{ id: string }>(`${act}/ads`, token, {
        name: adName,
        adset_id: adset.id,
        creative: { creative_id: creative.id },
        status: 'PAUSED',
        ...tracking(form.adset.pixelId),
      });
      result.created.ads.push({ id: ad.id, name: adName });
    }

    // 4. Activate everything we created
    if (req.status === 'ACTIVE') {
      step = 'activate';
      if (result.created.campaign) await graph.post(result.created.campaign.id, token, { status: 'ACTIVE' });
      await graph.post(adset.id, token, { status: 'ACTIVE' });
      for (const ad of result.created.ads) if (ad.id) await graph.post(ad.id, token, { status: 'ACTIVE' });
      result.activated = true;
    }

    result.ok = true;
    return result;
  } catch (e) {
    result.step = step;
    result.error = e instanceof GraphError ? e.meta : { message: (e as Error).message };
    return result;
  }
}
