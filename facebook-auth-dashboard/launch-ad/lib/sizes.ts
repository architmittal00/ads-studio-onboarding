// Where each of an ad's files goes. Meta takes one image or video per placement group: Feeds (4:5 or 1:1), Stories and Reels (9:16), and the
// right column and search (16:9 / 1.91:1). A file is placed by its SHAPE, so nobody has to name files in a special way or pick a slot:
// whatever is added, each file lands where it fits (and a file that does not fit anywhere new is set aside).
export type SizeRatio = '1:1' | '4:5' | '9:16' | '16:9';
export type Slot = 'feed' | 'story' | 'wide';
export const SLOT_NAME: Record<Slot, string> = { feed: 'Feeds', story: 'Stories and Reels', wide: 'Right column and search' };
export const SLOT_HINT: Record<Slot, string> = { feed: '4:5 or 1:1', story: '9:16', wide: '16:9 or 1.91:1' };

/** The slot a shape belongs to. */
export const slotOf = (ratio: SizeRatio): Slot => (ratio === '9:16' ? 'story' : ratio === '16:9' ? 'wide' : 'feed');

export interface Arranged<T> { main: T | null; story: T | null; wide: T | null; extra: T[] }

/**
 * Files in order of preference (the first of a kind wins) -> the ad's slots. `main` is the base media (it runs everywhere a more specific slot
 * does not): the best Feeds-shaped file, otherwise the vertical one, otherwise the wide one. The rest are `extra` (a second file of a kind already placed).
 */
export function arrangeSizes<T extends { ratio: SizeRatio }>(items: T[]): Arranged<T> {
  const feed = items.filter((i) => i.ratio === '4:5').concat(items.filter((i) => i.ratio === '1:1'));
  const vertical = items.filter((i) => i.ratio === '9:16');
  const wide = items.filter((i) => i.ratio === '16:9');
  const main = feed[0] || vertical[0] || wide[0] || null;
  const story = vertical.find((i) => i !== main) || null;
  const wideSlot = wide.find((i) => i !== main) || null;
  const used = new Set([main, story, wideSlot]);
  return { main, story, wide: wideSlot, extra: items.filter((i) => !used.has(i)) };
}

/** Where one file went, in words ("Stories and Reels"). */
export const slotLabel = (arr: Arranged<unknown>, item: unknown): string | null => (arr.main === item ? 'main' : arr.story === item ? SLOT_NAME.story : arr.wide === item ? SLOT_NAME.wide : null);
