// A messages.json catalogue read the way the browsers' i18n.getMessage reads
// it, for the places getMessage does not serve: a language chosen in the
// popup's settings (language.ts; getMessage only ever reads the browser's),
// the unit tests, which render the views in English (and in any other
// catalogue), and the checks that hold every translation to the English
// source. The extension bundles only the reading, not the checks.

export interface CatalogueEntry {
  message: string;
  description?: string;
  placeholders?: Record<string, { content: string; example?: string }>;
}

export type Catalogue = Record<string, CatalogueEntry>;

// The named placeholders a message uses ($ORIGIN$), lower-cased as the
// browsers match them; `$$` is a literal dollar sign, not a placeholder.
export function placeholderNames(message: string): string[] {
  const names: string[] = [];
  for (const m of message
    .replace(/\$\$/g, '')
    .matchAll(/\$([A-Za-z0-9_@]+)\$/g)) {
    names.push(m[1].toLowerCase());
  }
  return names;
}

// getMessage: each $NAME$ becomes its placeholder's content, then $1…$9 take
// the substitutions and $$ a dollar sign. A placeholder the entry does not
// declare is an error here (a browser would show it raw).
export function formatEntry(
  entry: CatalogueEntry,
  substitutions: readonly string[]
): string {
  const declared = new Map(
    Object.entries(entry.placeholders ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      v.content,
    ])
  );
  const named = entry.message.replace(
    /\$\$|\$([A-Za-z0-9_@]+)\$/g,
    (whole: string, name: string | undefined) => {
      if (name === undefined) {
        return whole;
      }
      const content = declared.get(name.toLowerCase());
      if (content === undefined) {
        throw new Error(`undeclared placeholder $${name}$`);
      }
      return content;
    }
  );
  return named.replace(/\$\$|\$([1-9])/g, (whole: string, n?: string) =>
    n === undefined ? '$' : substitutions[Number(n) - 1] ?? ''
  );
}

// The positional substitutions an entry takes: the highest $n its
// placeholders name.
export function substitutionCount(entry: CatalogueEntry): number {
  let most = 0;
  for (const p of Object.values(entry.placeholders ?? {})) {
    for (const m of p.content.matchAll(/\$([1-9])/g)) {
      most = Math.max(most, Number(m[1]));
    }
  }
  return most;
}

// A message source over one catalogue. It also holds each call to the entry's
// shape: a test that passes the wrong number of values fails.
export function catalogueSource(
  catalogue: Catalogue
): (key: string, substitutions: string[]) => string {
  return (key, substitutions) => {
    const entry = catalogue[key];
    if (entry === undefined) {
      return '';
    }
    const expected = substitutionCount(entry);
    if (substitutions.length !== expected) {
      throw new Error(
        `${key}: ${substitutions.length} substitutions for ${expected}`
      );
    }
    return formatEntry(entry, substitutions);
  };
}

// ── the rules every translation is held to ───────────────────────────────────
// One set, used by the tests over _locales and by the translation tool over the
// translation workspace (i18n_tool.ts), so a catalogue that passes there
// passes here.

// The extension's and the desktop app's names, never translated.
const DESKTOP_NAME = /AirNox Wallet/;
const EXTENSION_NAME = /AirNox(?! Wallet)/;

// The Chrome Web Store's limit on the summary.
export const DESCRIPTION_LIMIT = 132;

// What a message may hold besides text: $NAME$ placeholders and $$. Any
// other $ is one a browser would misread.
const hasStrayDollar = (message: string): boolean =>
  message.replace(/\$\$|\$[A-Za-z0-9_@]+\$/g, '').includes('$');

// Per-language rules, from AirNox Vault's glossary (the owner's answers).
const LANGUAGE_RULES: Record<string, { pattern: RegExp; rule: string }[]> = {
  ru: [{ pattern: /ё|Ё/, rule: 'е, never ё' }],
  hi: [{ pattern: /[०-९]/, rule: 'ASCII digits 0-9, never Devanagari' }],
};

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
}

// Everything wrong with one translation against the English source; [] when
// it may ship. `tag` is the BCP 47 tag its locale_tag must carry. An empty
// message is a missing translation.
export function catalogueProblems(
  catalogue: Catalogue,
  source: Catalogue,
  tag: string,
  language = tag.split('-')[0]
): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(catalogue)) {
    if (!(key in source)) {
      problems.push(`${key}: not in the English source`);
    }
  }
  for (const [key, en] of Object.entries(source)) {
    const entry = catalogue[key];
    const message = entry?.message;
    if (typeof message !== 'string' || message.trim() === '') {
      problems.push(`${key}: not translated`);
      continue;
    }
    if (key === 'locale_tag') {
      if (message !== tag) {
        problems.push(`locale_tag: ${message}, expected ${tag}`);
      }
      continue;
    }
    if (!sameSet(placeholderNames(message), placeholderNames(en.message))) {
      problems.push(
        `${key}: placeholders ${JSON.stringify(
          placeholderNames(message)
        )}, the English has ${JSON.stringify(placeholderNames(en.message))}`
      );
    }
    if (hasStrayDollar(message)) {
      problems.push(`${key}: a $ that is not a placeholder (write $$)`);
    }
    if (DESKTOP_NAME.test(en.message) && !DESKTOP_NAME.test(message)) {
      problems.push(`${key}: "AirNox Wallet" must stay as it is`);
    }
    if (EXTENSION_NAME.test(en.message) && !EXTENSION_NAME.test(message)) {
      problems.push(`${key}: "AirNox" must stay as it is`);
    }
    if (key === 'ext_description' && message.length > DESCRIPTION_LIMIT) {
      problems.push(
        `ext_description: ${message.length} characters, at most ${DESCRIPTION_LIMIT}`
      );
    }
    for (const { pattern, rule } of LANGUAGE_RULES[language] ?? []) {
      if (pattern.test(message)) {
        problems.push(`${key}: ${rule}`);
      }
    }
  }
  return problems;
}

// The source's own shape: every entry described, each placeholder used and
// declared, contents $1…$n with none skipped.
export function sourceProblems(source: Catalogue): string[] {
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(source)) {
    if (!/^[a-z0-9_]+$/.test(key)) {
      problems.push(`${key}: a key is lower-case letters, digits and _`);
    }
    if (!entry.message) {
      problems.push(`${key}: no message`);
    }
    if (!entry.description) {
      problems.push(`${key}: no description for the translators`);
    }
    const used = placeholderNames(entry.message ?? '');
    const declared = Object.keys(entry.placeholders ?? {});
    if (!sameSet(used, declared)) {
      problems.push(
        `${key}: uses ${used.join(',')}, declares ${declared.join(',')}`
      );
    }
    const contents = Object.values(entry.placeholders ?? {})
      .map((p) => p.content)
      .sort();
    const expected = contents.map((_, i) => `$${i + 1}`);
    if (JSON.stringify(contents) !== JSON.stringify(expected)) {
      problems.push(`${key}: placeholder contents ${contents.join(',')}`);
    }
  }
  return problems;
}

// The catalogue a browser reads, from a translation: the translated messages
// with the English placeholders (each catalogue must declare the ones its
// messages use) and descriptions, in the source's key order.
export function shippedCatalogue(
  catalogue: Catalogue,
  source: Catalogue
): Catalogue {
  const out: Catalogue = {};
  for (const [key, en] of Object.entries(source)) {
    const entry: CatalogueEntry = {
      message: catalogue[key].message,
      description: en.description,
    };
    if (en.placeholders) {
      entry.placeholders = en.placeholders;
    }
    out[key] = entry;
  }
  return out;
}
