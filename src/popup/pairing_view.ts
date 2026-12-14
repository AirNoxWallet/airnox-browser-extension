// Pure view logic for the pairing page — the testable core of pairing.ts, kept
// free of any DOM / browser API. The page pairs this extension with the desktop
// app by the one-time code the desktop shows: once the person presses Pair, it
// asks the desktop for a code, takes what the person types and reports how it
// went. Nothing reaches the desktop before that press: a dApp that opened the
// page cannot make the desktop show a code. Every failure offers "Try again",
// which starts a new attempt (and a new code on the desktop).

import { MessageKey, t } from '../i18n/i18n';
import { PairingFailure, PairingOutcome } from '../transport/pairing_flow';

// Where the page stands: waiting for the person to press Pair (`origin`: the
// dApp whose connect opened the page), asking the desktop for a code, checking
// a typed code, or an outcome of the pairing flow.
export type PairingStep =
  | { kind: 'ready'; origin?: string }
  | { kind: 'starting' }
  | { kind: 'checking' }
  | PairingOutcome;

export interface PairingView {
  tone: 'info' | 'ok' | 'warn' | 'error';
  title: string;
  detail: string;
  start: boolean; // the Pair button that asks the desktop for a code is shown
  codeEntry: boolean; // the code field and its Pair button are shown
  busy: boolean; // a frame is in flight: the controls are disabled
  tryAgain: boolean; // a new attempt is offered
  close: boolean; // the page is done: Close is offered
}

const view = (
  v: Partial<PairingView> & Pick<PairingView, 'title' | 'detail'>
): PairingView => ({
  tone: 'error',
  start: false,
  codeEntry: false,
  busy: false,
  tryAgain: false,
  close: false,
  ...v,
});

// The desktop's message as a sentence: its first letter raised, a full stop
// added. Its words are shown as they are, never rewritten nor translated.
const sentence = (message: string | undefined): string => {
  const m = (message ?? '').trim();
  if (m === '') {
    return '';
  }
  const s = m[0].toUpperCase() + m.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
};

// Each failure's title and advice, by message key; the texts are in the
// catalogues (_locales).
const FAILURES: Record<
  PairingFailure,
  { title: MessageKey; detail: MessageKey; tone?: PairingView['tone'] }
> = {
  unreachable: {
    title: 'pairing_failed_unreachable_title',
    detail: 'pairing_failed_unreachable_detail',
  },
  // RequestPending: the desktop already shows a prompt, most often this very
  // browser's first attempt, whose code dialog opened behind the browser.
  busy: {
    title: 'pairing_failed_busy_title',
    detail: 'pairing_failed_busy_detail',
    tone: 'warn',
  },
  cooldown: {
    title: 'pairing_failed_cooldown_title',
    detail: 'pairing_failed_cooldown_detail',
    tone: 'warn',
  },
  locked: {
    title: 'pairing_failed_locked_title',
    detail: 'pairing_failed_locked_detail',
    tone: 'warn',
  },
  'unlock-skipped': {
    title: 'pairing_failed_unlock_skipped_title',
    detail: 'pairing_failed_unlock_skipped_detail',
    tone: 'warn',
  },
  unsupported: {
    title: 'pairing_failed_unsupported_title',
    detail: 'pairing_failed_unsupported_detail',
  },
  incompatible: {
    title: 'pairing_failed_incompatible_title',
    detail: 'pairing_failed_incompatible_detail',
  },
  refused: {
    title: 'pairing_failed_refused_title',
    detail: 'pairing_failed_refused_detail',
  },
  malformed: {
    title: 'pairing_failed_malformed_title',
    detail: 'pairing_failed_malformed_detail',
  },
  'desktop-error': {
    title: 'pairing_failed_desktop_error_title',
    detail: 'pairing_failed_desktop_error_detail',
  },
  'bad-answer': {
    title: 'pairing_failed_bad_answer_title',
    detail: 'pairing_failed_bad_answer_detail',
  },
  interception: {
    title: 'pairing_failed_interception_title',
    detail: 'pairing_failed_interception_detail',
  },
  'connection-changed': {
    title: 'pairing_failed_connection_changed_title',
    detail: 'pairing_failed_connection_changed_detail',
  },
  'not-saved': {
    title: 'pairing_failed_not_saved_title',
    detail: 'pairing_failed_not_saved_detail',
  },
  'no-attempt': {
    title: 'pairing_failed_no_attempt_title',
    detail: 'pairing_failed_no_attempt_detail',
  },
};

const BAD_CODE: Record<'character' | 'length' | 'check', MessageKey> = {
  character: 'pairing_bad_code_character',
  length: 'pairing_bad_code_length',
  check: 'pairing_bad_code_check',
};

export function derivePairingView(step: PairingStep): PairingView {
  switch (step.kind) {
    case 'ready':
      return view({
        tone: 'info',
        title: t('pairing_ready_title'),
        detail:
          step.origin === undefined
            ? t('pairing_ready_detail')
            : t('pairing_ready_detail_origin', step.origin),
        start: true,
      });
    case 'starting':
      return view({
        tone: 'info',
        title: t('pairing_starting_title'),
        detail: t('pairing_starting_detail'),
        busy: true,
      });
    case 'enter-code':
      return view({
        tone: 'info',
        title: t('pairing_enter_title'),
        detail: t('pairing_enter_detail'),
        codeEntry: true,
      });
    case 'checking':
      return view({
        tone: 'info',
        title: t('pairing_checking_title'),
        detail: t('pairing_enter_detail'),
        codeEntry: true,
        busy: true,
      });
    case 'bad-code':
      return view({
        tone: 'warn',
        title: t('pairing_enter_title'),
        detail: t(BAD_CODE[step.reason]),
        codeEntry: true,
      });
    case 'paired':
      return view({
        tone: 'ok',
        title: t('pairing_paired_title'),
        detail: t('pairing_paired_detail'),
        close: true,
      });
    case 'failed': {
      const f = FAILURES[step.failure];
      const said = sentence(step.message);
      const advice = t(f.detail);
      return view({
        tone: f.tone ?? 'error',
        title: t(f.title),
        detail: said === '' ? advice : t('pairing_failed_said', said, advice),
        tryAgain: true,
      });
    }
  }
}

// The dApp whose connect opened the page, from the page's own query string: a
// label hint for the desktop's dialog. Taken only as a bare http(s) origin.
export function readOriginHint(search: string): string | undefined {
  const raw = new URLSearchParams(search).get('origin');
  if (!raw) {
    return undefined;
  }
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.origin === raw
      ? raw
      : undefined;
  } catch {
    return undefined;
  }
}
