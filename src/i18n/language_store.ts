// The browser half of the interface language (language.ts): the pick in
// storage.local, and the catalogues out of the extension's own package. Each
// context (the popup, the pairing window, the service worker) applies the pick
// for itself.

import browser from 'webextension-polyfill';

import { Catalogue } from './catalogue';
import {
  LANGUAGE_KEY,
  LanguageChoice,
  languageApplier,
  readLanguageChoice,
} from './language';
import { InterfaceLocale } from './locales';

// A file of this package, never a remote one: the CSP's connect-src allows the
// extension's own origin and the loopback socket, nothing else.
async function loadCatalogue(locale: InterfaceLocale): Promise<Catalogue> {
  const response = await fetch(
    browser.runtime.getURL(`_locales/${locale}/messages.json`)
  );
  return (await response.json()) as Catalogue;
}

export const applyLanguage = languageApplier(loadCatalogue);

export async function loadLanguageChoice(): Promise<LanguageChoice> {
  const stored = await browser.storage.local.get(LANGUAGE_KEY);
  return readLanguageChoice(stored[LANGUAGE_KEY]);
}

export async function saveLanguageChoice(
  choice: LanguageChoice
): Promise<void> {
  await browser.storage.local.set({ [LANGUAGE_KEY]: choice });
}
