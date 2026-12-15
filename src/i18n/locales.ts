// The interface languages (docs/plan_i18n.md). English is the source: every
// other catalogue is translated from _locales/en/messages.json, outside this
// repository, and lands here as a draft.

// The catalogue the browser falls back to (manifest default_locale).
export const SOURCE_LOCALE = 'en';

// The translations, by their _locales directory name (the browsers' own
// locale codes), each with the BCP 47 tag its catalogue's locale_tag carries:
// the same languages as AirNox Vault (D2).
export const TRANSLATIONS = {
  ar: 'ar',
  es: 'es',
  fr: 'fr',
  hi: 'hi',
  ko: 'ko',
  pt_BR: 'pt-BR',
  pt_PT: 'pt-PT',
  ru: 'ru',
  tr: 'tr',
  uk: 'uk',
  zh_CN: 'zh-CN',
} as const;

export type TranslationLocale = keyof typeof TRANSLATIONS;

// The source catalogue's tag: its copy is British English ("recognise", a
// list joined without a serial comma).
export const SOURCE_TAG = 'en-GB';

// The translations reviewed for release (D4): only these, and English, go into
// the store packages; a draft ships only in a --dev build. A locale joins this
// list together with its row in docs/i18n_review.md.
export const REVIEWED: readonly TranslationLocale[] = [
  'ar',
  'es',
  'fr',
  'hi',
  'ko',
  'pt_BR',
  'pt_PT',
  'ru',
  'tr',
  'uk',
  'zh_CN',
];

export function isTranslationLocale(name: string): name is TranslationLocale {
  return Object.prototype.hasOwnProperty.call(TRANSLATIONS, name);
}

// Whether a release package carries the catalogue in _locales/<name>.
export function shipsInRelease(name: string): boolean {
  return (
    name === SOURCE_LOCALE ||
    (isTranslationLocale(name) && REVIEWED.includes(name))
  );
}

// The languages written right to left, by the primary subtag of a tag.
const RTL_LANGUAGES: ReadonlySet<string> = new Set(['ar']);

export function isRtlTag(tag: string): boolean {
  return RTL_LANGUAGES.has(tag.split('-')[0].toLowerCase());
}
