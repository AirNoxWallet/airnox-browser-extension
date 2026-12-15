// The interface language a person picks in the popup's settings
// (docs/plan_i18n.md, D1). With no pick the browser chooses the catalogue and
// its own getMessage answers; a pick reads that language's catalogue from the
// package instead, because getMessage only ever answers in the browser's
// language.
//
// Pure: language_store.ts keeps the pick and fetches the catalogues.

import { Catalogue, formatEntry } from './catalogue';
import { MessageSource, setMessageSource } from './i18n';
import { InterfaceLocale, REVIEWED, SOURCE_LOCALE } from './locales';

export const LANGUAGE_KEY = 'airnox_language' as const;

// 'auto' follows the browser.
export type LanguageChoice = 'auto' | InterfaceLocale;

// The languages the menu offers: the ones every package carries. A draft is
// tried through the browser's own language (a --dev build).
export const OFFERED_LOCALES: readonly InterfaceLocale[] = [
  SOURCE_LOCALE,
  ...REVIEWED,
];

// A stored value → the pick. Anything the menu does not offer (nothing stored
// yet, a language a later version dropped) follows the browser.
export function readLanguageChoice(stored: unknown): LanguageChoice {
  return OFFERED_LOCALES.find((locale) => locale === stored) ?? 'auto';
}

function sourceOf(catalogue: Catalogue): MessageSource {
  return (key, substitutions) => {
    const entry = catalogue[key];
    return entry === undefined ? '' : formatEntry(entry, substitutions);
  };
}

// Puts a pick behind t(). Resolves true once its texts are in use, and false
// when a later pick overtook it, so two quick picks end on the last one
// whichever catalogue arrives first. A catalogue that cannot be read leaves
// the browser's language rather than no text at all.
export function languageApplier(
  loadCatalogue: (locale: InterfaceLocale) => Promise<Catalogue>
): (choice: LanguageChoice) => Promise<boolean> {
  let latest = 0;
  return async (choice) => {
    const turn = ++latest;
    const source =
      choice === 'auto'
        ? undefined
        : await loadCatalogue(choice).then(sourceOf, () => undefined);
    if (turn !== latest) {
      return false;
    }
    setMessageSource(source);
    return true;
  };
}
