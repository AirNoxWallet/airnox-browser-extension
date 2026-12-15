// The interface language picked in the popup's settings: what the menu offers,
// how a stored pick is read, and how a pick takes over the texts. The English
// catalogue goes back after each test (i18n_setup.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Catalogue } from '../src/i18n/catalogue';
import { isRtl, localeTag, t } from '../src/i18n/i18n';
import {
  OFFERED_LOCALES,
  languageApplier,
  readLanguageChoice,
} from '../src/i18n/language';
import { LANGUAGE_NAMES, shipsInRelease, tagOf } from '../src/i18n/locales';
import { readCatalogue, useEnglish } from './i18n_setup';

const fromDisk = (locale: string): Promise<Catalogue> =>
  Promise.resolve(readCatalogue(locale));

// The browser's own i18n API, answering in a language of its own.
function stubBrowser(text: string): () => void {
  const g = globalThis as { chrome?: unknown };
  const had = 'chrome' in g;
  const before = g.chrome;
  g.chrome = { i18n: { getMessage: () => text } };
  return () => {
    if (had) {
      g.chrome = before;
    } else {
      delete g.chrome;
    }
  };
}

test('the menu offers the languages every package carries, each by its own name', () => {
  for (const locale of OFFERED_LOCALES) {
    assert.ok(shipsInRelease(locale), locale);
    assert.ok(LANGUAGE_NAMES[locale], locale);
    assert.equal(readCatalogue(locale).locale_tag.message, tagOf(locale));
  }
  const names = OFFERED_LOCALES.map((locale) => LANGUAGE_NAMES[locale]);
  assert.equal(new Set(names).size, names.length);
});

test('a stored pick the menu does not offer follows the browser', () => {
  assert.equal(readLanguageChoice('ru'), 'ru');
  assert.equal(readLanguageChoice('en'), 'en');
  assert.equal(readLanguageChoice('auto'), 'auto');
  for (const stored of [undefined, null, 7, '', 'de', 'pt', 'toString']) {
    assert.equal(readLanguageChoice(stored), 'auto');
  }
});

test('a pick takes the texts from its catalogue, auto gives them back to the browser', async (c) => {
  const restore = stubBrowser('browser text');
  c.after(() => {
    restore();
    useEnglish();
  });
  const apply = languageApplier(fromDisk);
  for (const locale of OFFERED_LOCALES) {
    assert.equal(await apply(locale), true);
    assert.equal(localeTag(), tagOf(locale));
    assert.equal(isRtl(), locale === 'ar');
    assert.equal(
      t('status_ready_title'),
      readCatalogue(locale).status_ready_title.message
    );
    assert.ok(
      t('notice_connect', 'https://app.example').includes('https://app.example')
    );
  }
  assert.equal(await apply('auto'), true);
  assert.equal(t('status_ready_title'), 'browser text');
});

test('two quick picks end on the last one, whichever catalogue arrives first', async (c) => {
  c.after(useEnglish);
  let arriveRu: () => void = () => undefined;
  const ruArrives = new Promise<void>((resolve) => {
    arriveRu = resolve;
  });
  const apply = languageApplier(async (locale) => {
    if (locale === 'ru') {
      await ruArrives;
    }
    return readCatalogue(locale);
  });
  const first = apply('ru');
  const second = apply('fr');
  assert.equal(await second, true);
  arriveRu();
  assert.equal(await first, false);
  assert.equal(localeTag(), 'fr');
});

test('a catalogue that cannot be read leaves the browser language', async (c) => {
  const restore = stubBrowser('browser text');
  c.after(() => {
    restore();
    useEnglish();
  });
  const apply = languageApplier(() => Promise.reject(new Error('gone')));
  assert.equal(await apply('ru'), true);
  assert.equal(t('status_ready_title'), 'browser text');
});

test('both downloads on the not-connected card open the downloads page in a new tab', () => {
  const html = readFileSync(
    join(__dirname, '..', 'src/popup/popup.html'),
    'utf8'
  );
  for (const id of ['downloadLink', 'downloadButton']) {
    const tag = new RegExp(`<a\\s[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
    assert.match(tag, /href="https:\/\/airnox\.app\/downloads"/, id);
    assert.match(tag, /target="_blank"/, id);
    assert.match(tag, /rel="noopener noreferrer"/, id);
  }
  // In the order they are shown, and so reached by the keyboard.
  const at = (id: string): number => html.indexOf(`id="${id}"`);
  assert.ok(at('downloadLink') < at('retry'));
  assert.ok(at('retry') < at('downloadButton'));
});
