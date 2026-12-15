// Pure view logic for the toolbar popup — the testable core, kept free of any DOM
// / browser API so it can be unit-tested without a browser (the DOM wiring lives
// in popup.ts, the same split as transport.ts vs PostMessageTransport).
//
// The popup is a CONNECTION-STATE surface only: it shows whether the desktop is
// reachable + unlocked, never any wallet/account/asset/price data (that is
// desktop-only). It derives four states from the heartbeat's reply.

import { formatList, t } from '../i18n/i18n';
import { WEB3_PROTOCOL_VERSION, formatVersion } from '../protocol/envelope';
import {
  PageHoldersReply,
  StatusReply,
  WalletNotice,
} from '../protocol/bridge';

// An update prompt shown when the extension and desktop are protocol-incompatible
// by major version. `null` when compatible / unknown — nothing to show.
export interface VersionBanner {
  label: string; // the call to action ("Update the extension" / "…desktop app")
  detail: string; // the two versions, for context
}

export function deriveVersionBanner(reply: StatusReply): VersionBanner | null {
  const v = reply.version;
  if (!v || v.compatible) {
    return null;
  }
  const detail = t(
    'version_detail',
    formatVersion(v.desktop),
    formatVersion(WEB3_PROTOCOL_VERSION)
  );
  return {
    label:
      v.updateSide === 'extension'
        ? t('version_update_extension')
        : t('version_update_desktop'),
    detail,
  };
}

// A notice that another web3 wallet holds a provider global on the active tab,
// so the dApps there that look for a wallet the legacy way reach that wallet and
// not AirNox. `null` when AirNox holds every global it installs, when nothing
// holds one, or when the tab gave no answer (no content script there, or the
// page did not answer in time).
export interface HolderBanner {
  label: string;
  detail: string;
}

export function deriveHolderBanner(
  reply: PageHoldersReply | undefined
): HolderBanner | null {
  const h = reply?.holders;
  if (!h) {
    return null;
  }
  const evm = h.ethereum === 'other';
  const taken = [
    evm ? 'Ethereum' : undefined,
    h.tronWeb === 'other' || h.tronLink === 'other' || h.tron === 'other'
      ? 'TRON'
      : undefined,
    h.airnox === 'other' ? 'TON' : undefined,
  ].filter((name): name is string => name !== undefined);
  if (taken.length === 0) {
    return null;
  }
  // The network names are never translated; the language joins them.
  const names = formatList(taken);
  // EIP-6963 lets a dApp list every installed wallet, AirNox included, whoever
  // holds window.ethereum. TRON and TON have no such list that we serve.
  return {
    label: t('holder_title'),
    detail: evm ? t('holder_detail_listed', names) : t('holder_detail', names),
  };
}

// Validate a Manual-mode port string from the input → the integer, or null if it
// is not an unprivileged TCP port (the desktop binds 127.0.0.1 only and would
// reject a sub-1024 port that needs elevation). Trims whitespace; rejects
// empty / non-numeric.
export function parseManualPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isInteger(n) && n > 1024 && n <= 65535 ? n : null;
}

export type ConnState =
  | 'unlocked'
  | 'locked'
  | 'offline'
  | 'unpaired'
  | 'notice';

// The status block's one action: re-ping the desktop, or open the pairing
// window (the same as the Pairing row's Pair).
export interface StatusAction {
  kind: 'retry' | 'pair';
  label: string;
}

// How the not-connected card offers the desktop app: a button under its action
// for a person who never paired this browser (they may not have the app yet),
// a small link above it for one who has. null on every other card: there the
// desktop app answered, so it is installed.
export type DownloadOffer = 'button' | 'link' | null;

// The rendered view model for a state — what the status bar + rows show.
export interface StatusView {
  state: ConnState;
  label: string; // primary status label
  sublabel: string; // one-line context / guidance
  action: StatusAction | null; // the block's one action, if any
  // The block is a card (its title, its lines, its action as a full-width
  // button) for a state that stops every dApp (no desktop, or no pairing),
  // and for a site's request the desktop app is asking the person about.
  card: boolean;
  portWarn: boolean; // flag the port row (a wrong port is a common offline cause)
  download: DownloadOffer;
}

// What the switch card asks the person to do in the desktop app about a
// site's request. The origin is whole, never elided: the card wraps it.
function noticeBody(notice: WalletNotice): string {
  switch (notice.kind) {
    case 'connect':
      return t('notice_connect', notice.origin);
    case 'sign':
      return t('notice_sign', notice.origin);
    case 'review':
      return t('notice_review', notice.origin);
  }
}

// Map a heartbeat reply → the view. connected===false is offline regardless of
// `status`; a desktop that holds no pairing for this browser is unpaired,
// locked or not; a site's request the desktop is asking about comes next; a
// connected reply with no wallet_status is treated as locked (conservative —
// never claim "ready to sign" without confirmation). `paired`
// is whether this browser holds a pairing key (undefined while unknown), so the
// card never contradicts the Pairing row under it. `pairedOnce` is whether it
// ever completed a pairing, the key since lost or not (paired_once.ts).
export function deriveStatusView(
  reply: StatusReply,
  paired?: boolean,
  pairedOnce = false
): StatusView {
  if (!reply.connected) {
    if (reply.handshakeFailed === true) {
      // A desktop answered, so it is running: what failed is the proof of
      // this browser's pairing (another profile open, or one that no longer
      // holds it).
      return {
        state: 'offline',
        label: t('status_unconfirmed_title'),
        sublabel: t('status_unconfirmed_detail'),
        action: { kind: 'retry', label: t('action_try_again') },
        card: true,
        portWarn: false,
        download: null,
      };
    }
    return {
      state: 'offline',
      label: t('status_offline_title'),
      sublabel: t('status_offline_detail'),
      action: { kind: 'retry', label: t('action_try_again') },
      card: true,
      portWarn: true,
      download: pairedOnce || paired === true ? 'link' : 'button',
    };
  }
  if (reply.notPaired === true) {
    if (paired === true) {
      // This browser keeps a pairing the open profile does not hold.
      return {
        state: 'unpaired',
        label: t('status_unrecognised_title'),
        sublabel: t('status_unrecognised_detail'),
        action: { kind: 'pair', label: t('action_pair_again') },
        card: true,
        portWarn: false,
        download: null,
      };
    }
    return {
      state: 'unpaired',
      label: t('status_unpaired_title'),
      sublabel: t('status_unpaired_detail'),
      action: { kind: 'pair', label: t('action_pair') },
      card: true,
      portWarn: false,
      download: null,
    };
  }
  if (reply.notice) {
    // The desktop app is asking the person about a site's request in its own
    // window. The origin is shown whole: it is what they check there.
    return {
      state: 'notice',
      label: t('status_switch_title'),
      sublabel: noticeBody(reply.notice),
      action: null,
      card: true,
      portWarn: false,
      download: null,
    };
  }
  if (reply.status === 'unlocked') {
    return {
      state: 'unlocked',
      label: t('status_ready_title'),
      sublabel: t('status_ready_detail'),
      action: null,
      card: false,
      portWarn: false,
      download: null,
    };
  }
  return {
    state: 'locked',
    label: t('status_locked_title'),
    sublabel: t('status_locked_detail'),
    action: { kind: 'retry', label: t('action_retry') },
    card: false,
    portWarn: false,
    download: null,
  };
}

// Truncate the 36-char UUID iid to "8f3a…c1d2" (first 4 / last 4) for display.
// The full value is what the copy action yields. A non-UUID-length string is
// returned as-is (defensive).
export function truncateIid(iid: string): string {
  if (iid.length <= 9) {
    return iid;
  }
  return `${iid.slice(0, 4)}…${iid.slice(-4)}`;
}

// ── theme resolution ─────────────────────────────────────────────────────────
// The user's persisted choice; 'auto' follows the OS (prefers-color-scheme).
export type ThemeChoice = 'auto' | 'light' | 'dark';
export const THEME_KEY = 'theme' as const;

export function isThemeChoice(v: unknown): v is ThemeChoice {
  return v === 'auto' || v === 'light' || v === 'dark';
}

// Resolve the active theme to apply (data-theme on <html>).
export function resolveTheme(
  choice: ThemeChoice,
  prefersDark: boolean
): 'light' | 'dark' {
  if (choice === 'auto') {
    return prefersDark ? 'dark' : 'light';
  }
  return choice;
}

// The toggle cycles auto → light → dark → auto.
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  switch (choice) {
    case 'auto':
      return 'light';
    case 'light':
      return 'dark';
    case 'dark':
      return 'auto';
  }
}

// The toggle's glyph + accessible label for the CURRENT choice (what is active,
// not what clicking does).
export function themeToggleLabel(choice: ThemeChoice): {
  glyph: string;
  label: string;
} {
  switch (choice) {
    case 'auto':
      return { glyph: '◐', label: t('theme_auto') };
    case 'light':
      return { glyph: '☀', label: t('theme_light') };
    case 'dark':
      return { glyph: '☾', label: t('theme_dark') };
  }
}

// The popup's Pairing row: whether this instance holds a pairing key, and the
// action that opens the pairing page. `paired` is undefined while unknown.
export function pairingRow(paired: boolean | undefined): {
  value: string;
  action: string;
  detail: string;
} {
  if (paired === undefined) {
    return { value: '—', action: t('action_pair'), detail: '' };
  }
  if (!paired) {
    return {
      value: t('pairing_state_unpaired'),
      action: t('action_pair'),
      detail: '',
    };
  }
  return {
    value: t('pairing_state_paired'),
    action: t('action_pair_again'),
    detail: '',
  };
}
