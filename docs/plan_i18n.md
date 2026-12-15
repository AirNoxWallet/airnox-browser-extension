# Interface translations — plan

The extension speaks English only today. This plan brings its interface into
the same languages as AirNox Vault, by the same rule: a translation ships only
once a person who reads the language has reviewed it. The code side is done
(phase 1); the translations themselves are made outside this repository, in
the translation workspace (phase 2), and come in through a tool that holds
them to the rules the tests apply.

## Decisions

### D1. The browser's own i18n; the language follows the browser until one is picked

The text lives in `_locales/<locale>/messages.json` and is read with
`i18n.getMessage`, the mechanism both Chrome and Firefox provide. The browser
picks the catalogue from its own interface language and falls back to English
(`default_locale`) for a language with no catalogue.

The popup's settings page (the gear) has a language menu: `Same as browser`,
the default, or one of the languages the package carries, each by its own
name (`LANGUAGE_NAMES` in `src/i18n/locales.ts`). `getMessage` only ever
answers in the browser's language, so a picked language's catalogue is read
from the package and put behind `t()` (`src/i18n/language.ts`); the CSP's
`connect-src 'self'` is there for that read. The popup, the pairing window and
the toolbar tooltip follow the pick; the description on the browser's
extensions page and in the store cannot, and stays in the browser's language.
The pick is kept in `storage.local` (`airnox_language`). The first plan had no
menu; the owner asked for one, and it came with 0.2.2.

### D2. The languages: AirNox Vault's set

Eleven translations, the languages AirNox Vault carries:

| Language              | `_locales` | Tag (`locale_tag`) | AirNox Vault    |
| --------------------- | ---------- | ------------------ | --------------- |
| Arabic                | `ar`       | `ar`               | `values-ar`     |
| Spanish (Spain)       | `es`       | `es`               | `values-es`     |
| French                | `fr`       | `fr`               | `values-fr`     |
| Hindi                 | `hi`       | `hi`               | `values-hi`     |
| Korean                | `ko`       | `ko`               | `values-ko`     |
| Portuguese (Brazil)   | `pt_BR`    | `pt-BR`            | `values-pt`     |
| Portuguese (Portugal) | `pt_PT`    | `pt-PT`            | `values-pt-rPT` |
| Russian               | `ru`       | `ru`               | `values-ru`     |
| Turkish               | `tr`       | `tr`               | `values-tr`     |
| Ukrainian             | `uk`       | `uk`               | `values-uk`     |
| Chinese (Simplified)  | `zh_CN`    | `zh-CN`            | `values-zh-rCN` |

The directory names are the browsers' locale codes: Chrome knows `pt_BR` and
`pt_PT` but no bare `pt`, so Vault's `values-pt` (Brazilian) is `pt_BR` here.
German and Polish, drafted for Vault but outside its language list, are
outside this one too. The list is `TRANSLATIONS` in `src/i18n/locales.ts`; a
`_locales` directory it does not name fails the build.

### D3. English is the source

`_locales/en/messages.json` is the one source of every text. Its copy is
British English (`recognise`, lists joined without a serial comma), so its
`locale_tag` is `en-GB`. Each entry carries a `description` for the
translators: where the text shows, what it means, how long it may be. Values
go in through named placeholders (`$ORIGIN$`), so a translation can put them
in its own order. A key is lower-case letters, digits and `_`, grouped by
surface (`status_`, `pairing_`, `badge_`, `settings_`…).

`locale_tag` is not a text: each catalogue names its own BCP 47 tag, which
gives the page its `lang` and direction and the language its list joining
(`Intl.ListFormat`). The tool writes it; no one translates it. A browser in a
language with no catalogue reads English's, so the page says `en-GB`, not the
browser's language.

### D4. Drafts and reviewed translations (Vault's D17)

A translation enters `_locales` as a draft. A draft ships only in a `--dev`
build (`npm run build -- --dev`), where it can be read in the running
extension; the store packages carry English and the reviewed translations
only. A translation is reviewed when its security texts have been read line
by line and the whole catalogue checked in the running extension: Russian by
the owner, every other language by a native speaker. It then goes into
`REVIEWED` (`src/i18n/locales.ts`) together with its row in
`docs/i18n_review.md`; `test/i18n.test.ts` fails when the two disagree.

The security texts are the pairing window's: `pairing_enter_detail` (type the
code only in this window), `pairing_bad_code_*`, and the two failures that
say something other than the desktop answered, `pairing_failed_bad_answer_*`
and `pairing_failed_interception_*`. A translation must keep their strength:
an interception warning never reads as a typo.

### D5. The translation workspace

Translations are made in `../airnox-browser-extension-tr`, beside this
repository, not in it. `npm run i18n` keeps that workspace and this
repository in step:

| Command                      | What it does                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm run i18n -- sync`       | copy the English source into the workspace; add new keys, drop removed ones, mark changed ones |
| `npm run i18n -- status`     | per language: translated, empty, stale, other problems, in the repository, reviewed            |
| `npm run i18n -- check [ru]` | every problem, by the rules `test/i18n.test.ts` applies                                        |
| `npm run i18n -- apply ru`   | a translation with no problem, written to `_locales/ru/messages.json` as a draft               |

Each workspace entry keeps the English it translates (`en`). When the English
changes, `sync` keeps the translation, puts the new English in `en` and the
old one in `was`: the entry is stale until its message is updated and `was`
deleted, and `apply` refuses a catalogue with a stale entry. The workspace
also keeps the glossary, which extends AirNox Vault's with the extension's own
terms.

The rules (`catalogueProblems` in `src/i18n/catalogue.ts`), one set for the
tool and the tests:

- every key of the source translated, none added;
- the same placeholders as the English, and no `$` but a placeholder's or `$$`;
- `AirNox` and `AirNox Wallet` kept wherever the English has them;
- `ext_description` at most 132 characters (the Chrome Web Store's limit);
- `locale_tag` the language's tag;
- Russian with `е`, never `ё`; Hindi with ASCII digits (Vault's glossary).

### D6. What is translated, and what is not

Translated: the popup, the pairing window (its title too), the toolbar
tooltips, and the store summary (manifest `description` is
`__MSG_ext_description__`).

Not translated:

- the names `AirNox` (manifest `name`, `short_name`, the toolbar title, the
  name dApps see) and `AirNox Wallet`;
- network names (`Ethereum`, `TRON`, `TON`) and protocol values: origins,
  ports, versions, the instance id, the pairing code;
- the error messages a dApp's code receives (EIP-1193 and the other provider
  standards): developers read them, in English;
- what the desktop app says when a pairing fails: shown in its own words, as
  the desktop sent them, before the extension's translated advice
  (`pairing_failed_said` lets a language order the two).

### D7. Pages keep their English

`popup.html` and `pairing.html` keep their English text, and each text or
attribute a person reads carries the key that replaces it (`data-i18n`,
`data-i18n-aria-label`, `data-i18n-title`); `localizePage` swaps them in at
start. A test holds every such text equal to the catalogue's English and
fails on a text with no key. The modules that build text (`popup_view.ts`,
`pairing_view.ts`, `popup.ts`, `badge_state.ts`) take it only from `t()`, and
a test fails on a string literal there that reads as words.

### D8. Right to left

A catalogue whose tag is right-to-left (Arabic) sets `dir="rtl"` on the page,
and the stylesheet uses logical sides (`margin-inline-start`), so the popup
mirrors. Every value set into a sentence (an origin, a version, a port) is
wrapped in first-strong and pop-directional isolates, so it keeps its own
order inside Arabic text. The pairing code field stays `dir="ltr"` and
`lang="en"`: the code reads left to right, and its upper-casing follows ASCII
rules in every language (Turkish would show a typed `i` as `İ`).

### D9. No plural forms yet

No text counts anything (`16 characters` is a constant), so no message needs
plural forms, which `getMessage` does not have. A text that counts gets one key
per CLDR category it needs and `Intl.PluralRules` to pick the key; that design
comes with the first such text.

### D10. Store listings and releases

The store summary is translated with the package. The Chrome Web Store's
longer description and screenshots are written per language in its dashboard
for the languages the package carries. Adding a language to the store
packages is a release: a new version, signed again by AMO and reviewed again
by the Chrome Web Store (`docs/publishing.md`).

## Phases

1. **Code — done.** The catalogue, `t()`, page localisation, the review gate
   in the build, the rules, the tool, the tests. The English the extension
   shows is unchanged, byte for byte (the existing view tests assert it).
2. **Translation — in the workspace.** `npm run i18n -- sync` has written a
   catalogue per language; each is translated there, with the glossary, and
   checked with `npm run i18n -- check`.
3. **Drafts in the repository.** `npm run i18n -- apply <locale>`, then
   `npm test` and a `--dev` build, read in the running extension with the
   browser in that language (QA below).
4. **Review.** Per language, per D4; then `REVIEWED` and the review row.
5. **Release.** Version bump, `npm run package`, AMO signing, Chrome Web Store
   submission with the listing in the new languages.

## QA in the running extension

For each draft, with the browser's interface language set to it (Chromium:
`--lang=<locale>`; Firefox: `intl.locale.requested`), in a `--dev` build:

- every popup state (not connected, not paired, could not confirm, does not
  recognise, switch to AirNox Wallet, ready, locked), the version and
  holder banners, the Manual port row and its hints;
- every pairing window state, the failures included;
- the toolbar tooltip on a dApp tab, and the description on the browser's
  extensions page;
- fit: the popup is 320 px wide and its row labels sit in a narrow column, so
  a long label wraps (check Russian, Ukrainian, French, Spanish, Portuguese,
  Turkish); buttons stay on one line;
- Arabic: the page mirrors, origins and versions keep their order, the code
  field stays left to right;
- Hindi, Chinese, Korean, Arabic: the system fallback font draws the text
  without clipping.
