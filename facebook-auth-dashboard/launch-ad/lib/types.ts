/** Where the ad goes: NEW = a new campaign with its first ad set, EXISTING = a new ad set in an existing campaign, AD_ONLY = an existing ad set */
export type Mode = 'NEW' | 'EXISTING' | 'AD_ONLY';

export interface GeoItem { key: string; name: string; type: string; country_code?: string }
export interface LocaleItem { key: number; name: string }
/** A detailed targeting pick: an interest (no `type`), or a behavior, life event, household income… (`type` is Meta's kind, see lib/detailedTargeting.js) */
export interface InterestItem { id: string; name: string; type?: string }
/** A custom audience or lookalike of the ad account */
export interface AudienceItem { id: string; name: string; subtype?: string }

export interface AdAccount { id: string; account_id: string; name: string; currency: string; account_status?: number; timezone_name?: string; business?: { id: string; name: string } }

export interface CampaignLite {
  id: string;
  name: string;
  objective: string;
  status?: string;
  effective_status?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  bid_strategy?: string;
  promoted_object?: { product_catalog_id?: string };
  adsets?: { summary?: { total_count?: number } };
  updated_time?: string;
  /** Last 7 days */
  insights?: { data?: Insight[] };
}

/** Meta insights row (last 7 days): spend is in currency units, not minor units. */
export interface Insight { spend?: string; actions?: { action_type: string; value: string }[]; purchase_roas?: { action_type: string; value: string }[] }

export interface AdsetLite {
  id: string;
  name: string;
  status?: string;
  effective_status?: string;
  campaign?: CampaignLite;
  optimization_goal?: string;
  billing_event?: string;
  destination_type?: string;
  /** A dynamic creative ad set takes one ad only (and its own kind of creative) */
  is_dynamic_creative?: boolean;
  promoted_object?: { pixel_id?: string; custom_event_type?: string; product_set_id?: string; product_catalog_id?: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  targeting?: any;
  attribution_spec?: { event_type: string; window_days: number }[];
  daily_budget?: string;
  lifetime_budget?: string;
  bid_strategy?: string;
  bid_amount?: number;
  start_time?: string;
  end_time?: string;
  updated_time?: string;
  insights?: { data?: Insight[] };
  ads?: { summary?: { total_count?: number } };
}

export interface FormState {
  campaign: {
    name: string;
    objective: string;
    setup: 'MANUAL' | 'ADVANTAGE_PLUS';
    bidStrategy: string;
    bidAmount: string;
    roasFloor: string;
    catalogEnabled: boolean;
    catalogId: string;
  };
  /** level = where the budget lives; entering an amount at one level disables the other */
  budget: { level: 'CAMPAIGN' | 'ADSET'; type: 'DAILY' | 'LIFETIME'; amount: string; endDate: string };
  adset: {
    name: string;
    goal: string;
    event: string;
    pixelId: string;
    audienceType: 'ADVANTAGE' | 'INTEREST' | 'SAVED';
    interests: InterestItem[];
    savedAudienceId: string;
    locations: GeoItem[];
    ageMin: number;
    ageMax: number;
    gender: 'ALL' | 'MALE' | 'FEMALE';
    locales: LocaleItem[];
    /** Custom audiences and lookalikes to include / exclude (they belong to the ad account) */
    customAudiences: AudienceItem[];
    excludedAudiences: AudienceItem[];
    /** Advantage detailed targeting: Meta may go beyond the chosen interests when it expects better results */
    expandInterests: boolean;
    placement: 'ADVANTAGE' | 'MANUAL';
    platforms: string[];
    /** Manual placements: the positions ticked for Facebook and Instagram (all ticked = Meta's default, nothing is sent) */
    fbPositions: string[];
    igPositions: string[];
    devices: 'ALL' | 'MOBILE' | 'DESKTOP';
    os: ('iOS' | 'Android')[];
    attribution: string;
    /** Schedule: empty = start as soon as published (datetime-local value) */
    startTime: string;
    // catalog only
    productSetId: string;
    catalogAudience: 'RETARGET' | 'BROAD';
    /** Meta's retargeting presets; UPSELL / CROSS_SELL target people from crossSellSourceSetId */
    retargetPreset: 'VIEWED_OR_ATC' | 'ATC' | 'UPSELL' | 'CROSS_SELL' | 'CUSTOM';
    retargetEvents: string[];
    retargetDays: number;
    excludePurchasers: boolean;
    excludeDays: number;
    crossSellSourceSetId: string;
  };
  ad: {
    /** CATALOG = catalog template ad; UPLOAD = new ad from an uploaded image or video; POST = existing FB/IG post */
    kind: 'CATALOG' | 'UPLOAD' | 'POST';
    /** The ad is built before choosing where it goes (always true: every flow starts with the ad) */
    adFirst: boolean;
    imageHash: string;
    imageUrl: string;
    imageName: string;
    /** Uploaded video (image/video ad): its Meta id, processing status and a local preview URL; imageHash is its thumbnail */
    videoId: string;
    videoStatus: '' | 'uploading' | 'processing' | 'ready' | 'error';
    videoUrl: string;
    /** Optional separate image or video for Stories and Reels (9:16); same fields as the main media. Empty = main media everywhere */
    /** Ad text in several languages: which one is showing (and used by the ad), each language's saved text, and the English each translation was made from */
    /** Aspect ratio the first image/video is for, and the one the optional second size is for (9:16 goes to Stories and Reels) */
    ratio: '1:1' | '4:5' | '9:16' | '16:9';
    storyRatio: '1:1' | '4:5' | '9:16' | '16:9';
    copyLang: 'EN' | 'HI' | 'TE' | 'TA' | 'ML' | 'KN' | 'HINGLISH';
    copyVersions: Partial<Record<'EN' | 'HI' | 'TE' | 'TA' | 'ML' | 'KN' | 'HINGLISH', { message: string; headline: string; description: string }>>;
    /** The English text the person confirmed as final before it was translated (asked again only if the English changes) */
    copyConfirmed: { message: string; headline: string; description: string } | null;
    /** More text versions (besides message / headline / description) sent to Meta together, so it can test them (Bulk Launch Ads) */
    extraTexts?: { message: string; headline: string; description: string }[];
    copyFrom: Partial<Record<'HI' | 'TE' | 'TA' | 'ML' | 'KN' | 'HINGLISH', { message: string; headline: string; description: string }>>;
    storyImageHash: string;
    storyImageUrl: string;
    storyImageName: string;
    storyVideoId: string;
    storyVideoStatus: '' | 'uploading' | 'processing' | 'ready' | 'error';
    storyVideoUrl: string;
    /** Bulk Launch: an optional third size for the right column and search (16:9); the video's thumbnail hash goes in wideImageHash */
    wideImageHash?: string;
    wideVideoId?: string;
    wideRatio?: '16:9';
    postSource: 'FACEBOOK' | 'INSTAGRAM';
    postId: string;
    postPreview: string;
    /** The chosen post's media, for a playable preview (videos, carousel items) */
    postMedia: PostMedia[];
    name: string;
    pageId: string;
    instagramUserId: string;
    format: 'CAROUSEL' | 'SINGLE';
    /** Meta catalog media: product images, multi-image slideshow per card, or product video when available */
    media: 'IMAGES' | 'SLIDESHOW' | 'VIDEO';
    /** Catalog ads: website only, or open the app via the catalog's deep links with the website as backup */
    destination: 'WEBSITE' | 'APP_WEB';
    message: string;
    headline: string;
    description: string;
    cta: string;
    link: string;
    endCard: boolean;
    /** URL parameters (UTM) appended to every product link */
    urlTags: UrlTags;
  };
}

export interface PostMedia { type: 'image' | 'video'; url: string; poster?: string }

export interface UrlTags { source: string; medium: string; campaign: string; content: string; term: string }

/** What the current screen is building. Derived from mode + chosen campaign. */
export interface FlowContext {
  mode: Mode;
  needsCampaign: boolean;
  objective: string;
  isCatalog: boolean;
  catalogId: string;
  /** Budget lives on the ad set (new campaign with ad set budget, or existing campaign without one) */
  adsetBudget: boolean;
  /** Existing campaign already has a campaign budget */
  campaignHasBudget: boolean;
  showBudget: boolean;
  /** A catalog template ad will be created */
  needsAd: boolean;
  /** Catalog ad inside a campaign without a catalog (ad-level catalog and product set) */
  adLevelCatalog: boolean;
  /** A normal (non-catalog) ad will be created: uploaded image or existing post */
  needsStandardAd: boolean;
}

export interface LaunchRequest {
  accountId: string;
  currency: string;
  mode: Mode;
  status: 'PAUSED' | 'ACTIVE';
  form: FormState;
  existingCampaign?: CampaignLite;
  /** AD_ONLY: the existing ad set the ad is added to */
  targetAdset?: AdsetLite;
  /** AD_ONLY with several ad sets: the ad is added to each (takes the place of targetAdset) */
  targetAdsets?: AdsetLite[];
}

export interface LaunchResult {
  ok: boolean;
  created: { campaign?: { id: string; name: string }; adset?: { id: string; name: string }; creative?: { id: string }; ads: { id: string; name: string }[]; /** AD_ONLY into several ad sets: every ad set that got the ad (`adset` is the first) */ adsets?: { id: string; name: string }[] };
  /** AD_ONLY into several ad sets: the ones the ad could not be added to */
  failures?: { adset: string; step: string; error: MetaError }[];
  activated: boolean;
  /** Something was left out but the launch went through (e.g. the separate Stories / Reels media) */
  warning?: string;
  error?: MetaError;
  step?: string;
}

/** One Graph API request, recorded on the server and shown in the API log. Secrets are removed. */
export interface GraphCall {
  id: string;
  at: number;
  method: string;
  path: string;
  params: Record<string, unknown>;
  status: number;
  ms: number;
  ok: boolean;
  response?: unknown;
  truncated?: boolean;
}

export interface MetaError { message: string; title?: string; userMessage?: string; code?: number; subcode?: number; fbtraceId?: string }
