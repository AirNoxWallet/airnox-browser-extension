// The static text of an extension page, translated in place. The HTML keeps
// its English text (a test holds it equal to the English catalogue), and each
// element marks the key that replaces it:
//
//   data-i18n="key"             its text
//   data-i18n-aria-label="key"  its aria-label
//   data-i18n-title="key"       its title
//
// The page also takes the catalogue's language and direction.

import { MessageKey, isRtl, localeTag, t } from './i18n';

const ATTRIBUTES: ReadonlyArray<readonly [string, string]> = [
  ['data-i18n-aria-label', 'aria-label'],
  ['data-i18n-title', 'title'],
];

export function localizePage(doc: Document): void {
  doc.documentElement.lang = localeTag();
  doc.documentElement.dir = isRtl() ? 'rtl' : 'ltr';
  doc.querySelectorAll<HTMLElement>('[data-i18n]').forEach((node) => {
    node.textContent = t(node.getAttribute('data-i18n') as MessageKey);
  });
  for (const [marker, attribute] of ATTRIBUTES) {
    doc.querySelectorAll<HTMLElement>(`[${marker}]`).forEach((node) => {
      node.setAttribute(attribute, t(node.getAttribute(marker) as MessageKey));
    });
  }
}
