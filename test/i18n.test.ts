// The interface text (docs/plan_i18n.md): one English source, every
// translation held to it by the same rules the translation tool applies, every
// key in use, the pages' static English equal to the catalogue, and no text
// left in the code that a translation would miss.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  Catalogue,
  catalogueProblems,
  catalogueSource,
  formatEntry,
  shippedCatalogue,
  sourceProblems,
} from '../src/i18n/catalogue';
import {
  formatList,
  isRtl,
  localeTag,
  setMessageSource,
  t,
} from '../src/i18n/i18n';
import {
  REVIEWED,
  SOURCE_TAG,
  TRANSLATIONS,
  isRtlTag,
  isTranslationLocale,
  shipsInRelease,
} from '../src/i18n/locales';
import { readCatalogue, useEnglish } from './i18n_setup';

const ROOT = join(__dirname, '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');
const en = readCatalogue('en');

function filesUnder(dir: string, ext: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith(ext))
    .map((f) => `${dir}/${f}`);
}

// ── the source ───────────────────────────────────────────────────────────────

test('the English source is well formed and names its tag', () => {
  assert.deepEqual(sourceProblems(en), []);
  assert.equal(en.locale_tag.message, SOURCE_TAG);
});

test('every catalogue in _locales is English or a planned translation', () => {
  for (const dir of readdirSync(join(ROOT, '_locales'))) {
    assert.ok(dir === 'en' || isTranslationLocale(dir), dir);
  }
});

test('every translation in _locales passes the rules and is in shipped form', () => {
  for (const dir of readdirSync(join(ROOT, '_locales'))) {
    if (!isTranslationLocale(dir)) {
      continue;
    }
    const catalogue = readCatalogue(dir);
    assert.deepEqual(
      catalogueProblems(catalogue, en, TRANSLATIONS[dir]),
      [],
      dir
    );
    // What i18n_tool.ts apply writes: the source's keys in its order, its
    // descriptions and placeholders.
    assert.deepEqual(catalogue, shippedCatalogue(catalogue, en), dir);
  }
});

test('a reviewed translation has its catalogue and its review record', () => {
  const record = read('docs/i18n_review.md');
  const rows = [...record.matchAll(/^\| `([a-z]{2}(?:_[A-Z]{2})?)` +\|/gm)].map(
    (m) => m[1]
  );
  assert.deepEqual([...rows].sort(), [...REVIEWED].sort());
  for (const locale of REVIEWED) {
    readCatalogue(locale);
    assert.ok(shipsInRelease(locale), locale);
  }
  assert.ok(shipsInRelease('en'));
  assert.ok(!shipsInRelease('de'));
});

// ── every key used, every text keyed ─────────────────────────────────────────

const PAGES = ['src/popup/popup.html', 'src/popup/pairing.html'];

test('every key of the source is used', () => {
  const code = filesUnder('src', '.ts').map(read).join('\n');
  const pages = PAGES.map(read).join('\n');
  const manifest = read('manifest.json');
  const unused = Object.keys(en).filter(
    (key) =>
      !code.includes(`'${key}'`) &&
      !pages.includes(`"${key}"`) &&
      !manifest.includes(`__MSG_${key}__`)
  );
  assert.deepEqual(unused, []);
});

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

// Text a page shows that no translation touches: the name, the site, the
// code field's shape.
const PAGE_LITERALS = new Set(['AirNox', 'airnox.app', 'XXXX-XXXX-XXXX-XXXX']);

for (const page of PAGES) {
  test(`${page}: its English is the catalogue's and every text is keyed`, () => {
    const html = read(page);
    const problems: string[] = [];
    // Text nodes: the tag that opens each one must key it.
    for (const m of html.matchAll(/<([^<>]*)>([^<]*)(?=<)/g)) {
      const [, tag, raw] = m;
      const text = squash(raw);
      if (!/\p{L}/u.test(text) || PAGE_LITERALS.has(text)) {
        continue;
      }
      const key = /data-i18n="([a-z0-9_]+)"/.exec(tag)?.[1];
      if (key === undefined) {
        problems.push(`no data-i18n on "${text}"`);
      } else if (squash(en[key]?.message ?? '') !== text) {
        problems.push(`${key}: "${text}" is not the catalogue's English`);
      }
    }
    // Attributes a person reads (or hears).
    for (const m of html.matchAll(/<[a-z][^<>]*>/g)) {
      const tag = m[0];
      for (const a of tag.matchAll(
        /\s(aria-label|title|placeholder|alt)="([^"]*)"/g
      )) {
        const [, name, value] = a;
        if (!/\p{L}/u.test(value) || PAGE_LITERALS.has(value)) {
          continue;
        }
        const key = new RegExp(`data-i18n-${name}="([a-z0-9_]+)"`).exec(
          tag
        )?.[1];
        if (key === undefined) {
          problems.push(`no data-i18n-${name} on ${name}="${value}"`);
        } else if (squash(en[key]?.message ?? '') !== squash(value)) {
          problems.push(
            `${key}: ${name}="${value}" is not the catalogue's English`
          );
        }
      }
    }
    assert.deepEqual(problems, []);
  });
}

test('the pairing code field reads left to right with ASCII casing in every language', () => {
  const field = /<input[^>]*id="pairCode"[^>]*>/.exec(
    read('src/popup/pairing.html')
  );
  assert.ok(field);
  assert.match(field[0], /\slang="en"/);
  assert.match(field[0], /\sdir="ltr"/);
});

// The modules whose strings a person reads: their text comes from t(), so a
// string literal there that reads as words is a text no translation reaches.
const UI_MODULES = [
  'src/popup/popup_view.ts',
  'src/popup/pairing_view.ts',
  'src/popup/popup.ts',
  'src/popup/pairing.ts',
  'src/background/badge_state.ts',
  'src/background/badge.ts',
];

test('no interface module carries text of its own', () => {
  const hits: string[] = [];
  for (const file of UI_MODULES) {
    const code = read(file)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    for (const m of code.matchAll(
      /'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"/g
    )) {
      if (/\p{L}{2,} \p{L}{2,}/u.test(m[0])) {
        hits.push(`${file}: ${m[0].slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});

// ── how a message is read ────────────────────────────────────────────────────

test('a message reads as getMessage reads it', () => {
  const entry = {
    message: 'From $ORIGIN$ to $Port$, $$5.',
    placeholders: {
      origin: { content: '$1' },
      port: { content: '$2' },
    },
  };
  assert.equal(
    formatEntry(entry, ['https://a.example', '8114']),
    'From https://a.example to 8114, $5.'
  );
  // A translation may put the values in its own order.
  assert.equal(
    formatEntry({ ...entry, message: '$PORT$ ← $ORIGIN$' }, ['o', 'p']),
    'p ← o'
  );
  assert.throws(() => formatEntry({ message: '$NOPE$' }, []), /undeclared/);
});

test('a call with the wrong number of values fails in the tests', () => {
  const source = catalogueSource(en);
  assert.throws(() => source('notice_connect', []), /0 substitutions for 1/);
  assert.equal(source('no_such_key', []), '');
  assert.equal(t('status_ready_title'), 'Ready to sign');
});

test('a right-to-left catalogue isolates each value and joins lists its way', (t2) => {
  t2.after(useEnglish);
  const ar: Catalogue = {
    locale_tag: { message: 'ar' },
    notice_connect: {
      message: 'اختر المحفظة للاتصال بـ $ORIGIN$ في AirNox Wallet.',
      placeholders: { origin: { content: '$1' } },
    },
  };
  setMessageSource(catalogueSource(ar));
  assert.equal(localeTag(), 'ar');
  assert.ok(isRtl());
  assert.ok(
    t('notice_connect', 'https://app.example').includes('⁨https://app.example⁩')
  );
  assert.equal(formatList(['Ethereum', 'TRON']), 'Ethereum وTRON');
  assert.ok(isRtlTag('ar') && !isRtlTag('en-GB') && !isRtlTag('ru'));
});

test('English needs no isolation and joins lists without a serial comma', () => {
  assert.equal(localeTag(), 'en-GB');
  assert.equal(isRtl(), false);
  assert.equal(
    t('notice_review', 'https://app.example'),
    'Review the request from https://app.example in AirNox Wallet.'
  );
  assert.equal(
    formatList(['Ethereum', 'TRON', 'TON']),
    'Ethereum, TRON and TON'
  );
});

// ── the rules a translation is held to ───────────────────────────────────────

// The English itself, retagged: a catalogue with nothing wrong.
function copyOfEnglish(tag: string): Catalogue {
  const out: Catalogue = JSON.parse(JSON.stringify(en)) as Catalogue;
  out.locale_tag.message = tag;
  return out;
}

test('a complete translation passes', () => {
  assert.deepEqual(catalogueProblems(copyOfEnglish('ru'), en, 'ru'), []);
});

test('the rules find what a translation gets wrong', () => {
  const ru = copyOfEnglish('ru');
  delete ru.status_ready_title;
  ru.extra_key = { message: 'x' };
  ru.action_close.message = '';
  ru.notice_connect.message = 'Выберите кошелек для $SITE$ в AirNox Wallet.';
  ru.version_detail.message =
    'Десктоп: $DESKTOP$, расширение: $EXTENSION$, 5$.';
  ru.status_offline_title.message = 'Кошелек не подключен';
  ru.badge_ready.message = 'Готово к подписи';
  ru.ext_description.message = `AirNox Wallet ${'ж'.repeat(130)}`;
  ru.status_locked_title.message = 'Кошелёк заблокирован';
  const problems = catalogueProblems(ru, en, 'ru');
  const has = (pattern: RegExp): void =>
    assert.ok(
      problems.some((p) => pattern.test(p)),
      `${pattern} in ${problems.join(' | ')}`
    );
  has(/^extra_key: not in the English source/);
  has(/^status_ready_title: not translated/);
  has(/^action_close: not translated/);
  has(/^notice_connect: placeholders \["site"\]/);
  has(/^version_detail: a \$ that is not a placeholder/);
  has(/^status_offline_title: "AirNox Wallet" must stay/);
  has(/^badge_ready: "AirNox" must stay/);
  has(/^ext_description: 144 characters/);
  has(/^status_locked_title: е, never ё/);
  assert.deepEqual(catalogueProblems(copyOfEnglish('pt-PT'), en, 'pt-BR'), [
    'locale_tag: pt-PT, expected pt-BR',
  ]);
  const hi = copyOfEnglish('hi');
  hi.settings_hint_bad_port.message = 'पोर्ट १०२५–६५५३५';
  assert.ok(
    catalogueProblems(hi, en, 'hi').some((p) => /never Devanagari/.test(p))
  );
});
