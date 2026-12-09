/** Placements a creative can be previewed in: Meta renders each one itself (generatepreviews), so it is what Ads Manager shows. */
export interface PreviewPlacement { key: string; label: string; format: string; group: 'Facebook' | 'Instagram' }

export const PREVIEW_PLACEMENTS: PreviewPlacement[] = [
  { key: 'fb-feed', label: 'Feed', format: 'MOBILE_FEED_STANDARD', group: 'Facebook' },
  { key: 'fb-feed-desktop', label: 'Feed (desktop)', format: 'DESKTOP_FEED_STANDARD', group: 'Facebook' },
  { key: 'fb-story', label: 'Stories', format: 'FACEBOOK_STORY_MOBILE', group: 'Facebook' },
  { key: 'fb-reels', label: 'Reels', format: 'FACEBOOK_REELS_MOBILE', group: 'Facebook' },
  { key: 'fb-right', label: 'Right column', format: 'RIGHT_COLUMN_STANDARD', group: 'Facebook' },
  { key: 'fb-market', label: 'Marketplace', format: 'MARKETPLACE_MOBILE', group: 'Facebook' },
  { key: 'ig-feed', label: 'Feed', format: 'INSTAGRAM_STANDARD', group: 'Instagram' },
  { key: 'ig-story', label: 'Stories', format: 'INSTAGRAM_STORY', group: 'Instagram' },
  { key: 'ig-reels', label: 'Reels', format: 'INSTAGRAM_REELS', group: 'Instagram' },
];
export const PREVIEW_FORMATS = PREVIEW_PLACEMENTS.map((p) => p.format);

export interface PreviewFrame { src: string; width: number; height: number }
