// Loaded before every test file (`npm test` requires it): the tests run as an
// English browser would, with the views' texts read from the English
// catalogue through the same placeholder rules as the browsers' getMessage. A
// test that renders another language installs that catalogue itself, and puts
// this one back after.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Catalogue, catalogueSource } from '../src/i18n/catalogue';
import { setMessageSource } from '../src/i18n/i18n';

export function readCatalogue(locale: string): Catalogue {
  return JSON.parse(
    readFileSync(
      join(__dirname, '..', '_locales', locale, 'messages.json'),
      'utf8'
    )
  ) as Catalogue;
}

export function useEnglish(): void {
  setMessageSource(catalogueSource(readCatalogue('en')));
}

useEnglish();
