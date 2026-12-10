/** Shared by the server (writes the text) and the browser (shows it). */
export type CopyLanguage = 'EN' | 'HINGLISH' | 'HI';

export interface CopyRequest {
  accountId: string;
  kind: 'IMAGE' | 'VIDEO';
  /** The image, or the video's cover image (kept as a fallback when the video can't be opened) */
  imageHash: string;
  /** Empty while the video is still uploading */
  videoId: string;
  /** A small low-resolution copy of the whole video made in the browser (MP4 as base64), if it could be made */
  proxy?: string;
  pageName: string;
  link: string;
  /** The call-to-action button's label, e.g. "Shop now" */
  cta: string;
  language: CopyLanguage;
  /** Offer or details the person wants mentioned. The only source of offers the AI may use. */
  offer: string;
  /** What is already written; the AI improves on it instead of ignoring it */
  draft: { message: string; headline: string; description: string };
  /** How many different versions to write (1 to 5, default 1) */
  versions?: number;
}

export interface CopyOption {
  primary_text: string;
  headline: string;
  description: string;
  /** Things in the text that Meta or ASCI often reject, or that need checking */
  warnings: string[];
}

export interface CopyResult {
  copy: CopyOption;
  /** Every version written, the first being `copy` (only when more than one was asked for) */
  copies?: CopyOption[];
  /** What the AI actually looked at */
  saw: 'VIDEO' | 'IMAGE' | 'COVER';
  /** Video only: the browser's low-resolution copy (silent), or the link to the video on Meta */
  via?: 'copy' | 'link';
  note?: string;
  model: string;
}

export interface AiStatus { enabled: boolean; /** Translating the ad text into regional languages (needs the same key) */ translate: boolean; translateModel: string; model: string; maxVideoSeconds: number; /** The browser should make a low-resolution copy of videos */ videoCopy: boolean }

export const COPY_LIMITS = { primary: 600, headline: 40, description: 250 };

/** Regional languages the ad text can be translated into (from English). */
export type TranslateLanguage = 'HI' | 'TE' | 'TA' | 'ML' | 'KN' | 'HINGLISH';
export const TRANSLATE_LANGUAGES: { key: TranslateLanguage; label: string; english: string }[] = [
  { key: 'HI', label: 'हिन्दी', english: 'Hindi' },
  { key: 'TE', label: 'తెలుగు', english: 'Telugu' },
  { key: 'TA', label: 'தமிழ்', english: 'Tamil' },
  { key: 'ML', label: 'മലയാളം', english: 'Malayalam' },
  { key: 'KN', label: 'ಕನ್ನಡ', english: 'Kannada' },
  { key: 'HINGLISH', label: 'Hinglish', english: 'Hinglish' },
];

/** The text's language in the ad: English (as written) or one of the translations. */
export type CopyLang = 'EN' | TranslateLanguage;
export interface CopyText { message: string; headline: string; description: string }

export interface TranslateRequest {
  language: TranslateLanguage;
  /** The English text the person has checked */
  draft: { message: string; headline: string; description: string };
}

export interface TranslateResult {
  copy: { primary_text: string; headline: string; description: string; warnings: string[] };
  model: string;
}
