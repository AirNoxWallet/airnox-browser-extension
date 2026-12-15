// Every text a person reads in the popup, the pairing window and the toolbar
// tooltip comes from t(): looked up by key in the catalogue of the browser's
// language, _locales/<locale>/messages.json, with English the fallback, or in
// the catalogue of the language chosen in the popup's settings (language.ts;
// docs/plan_i18n.md). A text meant for a dApp's code (an error message) stays
// English and does not come from here.
//
// No webextension-polyfill import: the views that call t() are unit-tested in
// Node, where the polyfill refuses to load. In a browser, the extension's own
// i18n API answers; a test installs a catalogue instead (setMessageSource).

import type en from '../../_locales/en/messages.json';
import { isRtlTag } from './locales';

export type MessageKey = keyof typeof en;

// A lookup with the browsers' getMessage contract: the message of `key` with
// its placeholders filled from `substitutions` ($1 the first), or '' for a key
// the catalogue does not hold.
export type MessageSource = (key: string, substitutions: string[]) => string;

interface I18nApi {
  getMessage(messageName: string, substitutions?: string[]): string;
}

function extensionApi(): I18nApi | undefined {
  const g = globalThis as {
    browser?: { i18n?: I18nApi };
    chrome?: { i18n?: I18nApi };
  };
  return g.browser?.i18n ?? g.chrome?.i18n;
}

let installed: MessageSource | undefined;
let tagCache: string | undefined;

// Replace the extension's i18n API as the source of every text (the chosen
// language's catalogue, or a test's); undefined puts the API back.
export function setMessageSource(source: MessageSource | undefined): void {
  installed = source;
  tagCache = undefined;
}

function lookup(key: string, substitutions: string[]): string {
  if (installed) {
    return installed(key, substitutions);
  }
  const api = extensionApi();
  if (!api) {
    throw new Error('i18n: no message source (not in an extension context)');
  }
  return api.getMessage(key, substitutions);
}

// The BCP 47 tag of the catalogue in use: the browser picks the catalogue, and
// each catalogue names its own language (locale_tag), so a browser language
// with no translation reads as the English it falls back to.
export function localeTag(): string {
  if (tagCache === undefined) {
    tagCache = lookup('locale_tag', []) || 'en';
  }
  return tagCache;
}

export function isRtl(): boolean {
  return isRtlTag(localeTag());
}

// First strong isolate … pop directional isolate: a value set into a
// right-to-left sentence (an origin, a version, a port) keeps its own order.
const FSI = '⁨';
const PDI = '⁩';

export function t(key: MessageKey, ...substitutions: string[]): string {
  const values = isRtl()
    ? substitutions.map((v) => `${FSI}${v}${PDI}`)
    : substitutions;
  const text = lookup(key, values);
  // An empty answer is a key the catalogues lack: show the key, which a test
  // would have caught, rather than a blank.
  return text === '' ? key : text;
}

// Names joined as the language joins a list ("Ethereum, TRON and TON").
export function formatList(items: readonly string[]): string {
  return new Intl.ListFormat(localeTag(), {
    style: 'long',
    type: 'conjunction',
  }).format(items);
}
