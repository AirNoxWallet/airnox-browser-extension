// The translation workspace's tool (docs/plan_i18n.md). The translations are
// made outside this repository, in a workspace beside it
// (../airnox-browser-extension-tr by default); this tool keeps that workspace
// in step with the English source and brings finished translations in.
//
//   npm run i18n -- sync   [workspace]            refresh the workspace from _locales/en
//   npm run i18n -- status [workspace]            how far each translation is
//   npm run i18n -- check  [workspace] [locale…]  every problem, by the rules the tests apply
//   npm run i18n -- apply  [workspace] locale…    copy finished translations into _locales
//
// A workspace catalogue, locales/<locale>/messages.json, holds per key:
//   message      the translation ('' while not translated)
//   en           the English it translates, as of the last sync
//   was          only when the English changed since the translation: the
//                English it was made from. Update the message, then delete
//                `was`; until then the entry is stale and cannot be applied.
//   description  the translators' note, copied from the source
// `apply` writes only what a browser reads: the messages, the descriptions and
// the English placeholders.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  Catalogue,
  catalogueProblems,
  shippedCatalogue,
  sourceProblems,
} from './src/i18n/catalogue';
import {
  REVIEWED,
  TRANSLATIONS,
  TranslationLocale,
  isTranslationLocale,
} from './src/i18n/locales';

const REPO = __dirname;
const SOURCE_FILE = path.join(REPO, '_locales', 'en', 'messages.json');
const DEFAULT_WORKSPACE = path.join(REPO, '..', 'airnox-browser-extension-tr');

interface WorkspaceEntry {
  message: string;
  en: string;
  was?: string;
  description?: string;
}
type WorkspaceCatalogue = Record<string, WorkspaceEntry>;

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(file, 'utf8')) as T;

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const source = (): Catalogue => readJson<Catalogue>(SOURCE_FILE);
const localeFile = (workspace: string, locale: string): string =>
  path.join(workspace, 'locales', locale, 'messages.json');
const locales = (): TranslationLocale[] =>
  Object.keys(TRANSLATIONS) as TranslationLocale[];

function readWorkspace(
  workspace: string,
  locale: string
): WorkspaceCatalogue | undefined {
  const file = localeFile(workspace, locale);
  return existsSync(file) ? readJson<WorkspaceCatalogue>(file) : undefined;
}

// The workspace catalogue as the rules see it: the messages only.
function asCatalogue(ws: WorkspaceCatalogue): Catalogue {
  const out: Catalogue = {};
  for (const [key, entry] of Object.entries(ws)) {
    out[key] = { message: entry.message };
  }
  return out;
}

function problemsOf(
  ws: WorkspaceCatalogue,
  locale: TranslationLocale
): string[] {
  const stale = Object.entries(ws)
    .filter(([, e]) => e.was !== undefined)
    .map(([key]) => `${key}: stale, the English changed (see "was")`);
  return [
    ...catalogueProblems(asCatalogue(ws), source(), TRANSLATIONS[locale]),
    ...stale,
  ];
}

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
}

// ── sync ─────────────────────────────────────────────────────────────────────
function sync(workspace: string): void {
  const en = source();
  const bad = sourceProblems(en);
  if (bad.length > 0) {
    throw new Error(`the English source has problems:\n  ${bad.join('\n  ')}`);
  }
  writeJson(path.join(workspace, 'source', 'en', 'messages.json'), en);
  const dirty = git(['status', '--porcelain', '--', '_locales/en']) !== '';
  writeFileSync(
    path.join(workspace, 'source', 'BASE'),
    `${git(['rev-parse', 'HEAD'])}${
      dirty ? ' (with uncommitted changes)' : ''
    }\n` + `${new Date().toISOString()}\n`
  );
  for (const locale of locales()) {
    const old = readWorkspace(workspace, locale) ?? {};
    const next: WorkspaceCatalogue = {};
    let added = 0;
    let staled = 0;
    for (const [key, src] of Object.entries(en)) {
      const prev = old[key];
      const description = src.description;
      if (key === 'locale_tag') {
        next[key] = {
          message: TRANSLATIONS[locale],
          en: src.message,
          description,
        };
      } else if (!prev || prev.message.trim() === '') {
        next[key] = { message: '', en: src.message, description };
        added += prev ? 0 : 1;
      } else if (prev.en === src.message) {
        next[key] = { message: prev.message, en: src.message, description };
        if (prev.was !== undefined) {
          next[key] = { ...next[key], was: prev.was };
        }
      } else {
        next[key] = {
          message: prev.message,
          en: src.message,
          was: prev.was ?? prev.en,
          description,
        };
        staled += prev.was === undefined ? 1 : 0;
      }
    }
    const dropped = Object.keys(old).filter((k) => !(k in en));
    writeJson(localeFile(workspace, locale), next);
    const notes = [
      added ? `${added} new` : '',
      staled ? `${staled} newly stale` : '',
      dropped.length ? `${dropped.length} dropped: ${dropped.join(', ')}` : '',
    ].filter(Boolean);
    console.log(`${locale.padEnd(6)} ${notes.join('; ') || 'up to date'}`);
  }
}

// ── status ───────────────────────────────────────────────────────────────────
function status(workspace: string): void {
  const en = source();
  const total = Object.keys(en).length - 1; // locale_tag is the tool's
  console.log('locale  done/total  empty  stale  problems  in repo  reviewed');
  for (const locale of locales()) {
    const ws = readWorkspace(workspace, locale);
    if (!ws) {
      console.log(`${locale.padEnd(7)} (no catalogue: run sync)`);
      continue;
    }
    const entries = Object.entries(ws).filter(([k]) => k !== 'locale_tag');
    const empty = entries.filter(([, e]) => e.message.trim() === '').length;
    const stale = entries.filter(([, e]) => e.was !== undefined).length;
    const problems = problemsOf(ws, locale).filter(
      (p) => !p.endsWith(': not translated') && !p.includes(': stale,')
    ).length;
    const inRepo = existsSync(path.join(REPO, '_locales', locale));
    console.log(
      [
        locale.padEnd(7),
        `${total - empty}/${total}`.padStart(10),
        String(empty).padStart(6),
        String(stale).padStart(6),
        String(problems).padStart(9),
        (inRepo ? 'yes' : 'no').padStart(8),
        (REVIEWED.includes(locale) ? 'yes' : 'no').padStart(9),
      ].join(' ')
    );
  }
}

// ── check ────────────────────────────────────────────────────────────────────
function check(workspace: string, only: string[]): boolean {
  let clean = true;
  for (const locale of only.length > 0 ? only : locales()) {
    if (!isTranslationLocale(locale)) {
      throw new Error(`${locale}: not one of ${locales().join(', ')}`);
    }
    const ws = readWorkspace(workspace, locale);
    if (!ws) {
      console.log(`${locale}: no catalogue (run sync)`);
      clean = false;
      continue;
    }
    const problems = problemsOf(ws, locale);
    if (problems.length === 0) {
      console.log(`${locale}: ready`);
    } else {
      clean = false;
      console.log(`${locale}: ${problems.length} problems`);
      for (const p of problems) {
        console.log(`  ${p}`);
      }
    }
  }
  return clean;
}

// ── apply ────────────────────────────────────────────────────────────────────
// A translation lands in _locales as a draft: it ships in a --dev build, and
// in the store packages only once it is reviewed (src/i18n/locales.ts,
// REVIEWED, with its row in docs/i18n_review.md).
function apply(workspace: string, only: string[]): boolean {
  if (only.length === 0) {
    throw new Error('apply: name the locales to bring in');
  }
  if (!check(workspace, only)) {
    console.log('nothing applied: fix the problems above first');
    return false;
  }
  for (const locale of only) {
    const ws = readWorkspace(workspace, locale) as WorkspaceCatalogue;
    writeJson(
      path.join(REPO, '_locales', locale, 'messages.json'),
      shippedCatalogue(asCatalogue(ws), source())
    );
    console.log(`${locale}: written to _locales/${locale}/messages.json`);
  }
  return true;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const workspaceArg = rest[0] !== undefined && !isTranslationLocale(rest[0]);
  const workspace = path.resolve(workspaceArg ? rest[0] : DEFAULT_WORKSPACE);
  const named = workspaceArg ? rest.slice(1) : rest;
  switch (command) {
    case 'sync':
      sync(workspace);
      return 0;
    case 'status':
      status(workspace);
      return 0;
    case 'check':
      return check(workspace, named) ? 0 : 1;
    case 'apply':
      return apply(workspace, named) ? 0 : 1;
    default:
      console.log(
        'usage: npm run i18n -- sync|status|check|apply [workspace] [locale…]'
      );
      return 2;
  }
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
