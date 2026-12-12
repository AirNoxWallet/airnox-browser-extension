// When a site's connect or sign request that went to the desktop may raise the
// toolbar popup on its "Switch to AirNox Wallet" card. The desktop asks the
// person about the request in its own window, which may be behind the browser;
// the card tells them to go there. The rules are the ones the popup on a
// connect that found no desktop follows (unreachable_popup.ts): only for a
// request from the active tab of its window, in that window, and for an origin
// at most once per cooldown, over a record of its own so neither popup holds
// the other back. The cooldown is short, since every request is the person's
// own, yet a page that signs in a loop raises the popup once per cooldown.
//
// A request the desktop answers at once (a site it already connected, a
// method it refuses) asks the person nothing: the popup waits a moment for the
// answer first, and opens nothing once the request has one. It opens only on a
// desktop that answers a fresh probe and holds this browser's pairing; any
// other state is the not-connected, not-paired or could-not-confirm card's.
//
// Pure: the worker injects the tab lookup, the gate, the probe, the wait, the
// card's notice and openPopup.

import { WalletNotice, WalletNoticeKind } from '../protocol/bridge';

export const WALLET_NOTICE_COOLDOWN_MS = 30_000;

// How long a request may take before the popup opens for it: a desktop that
// answers without asking the person does so well inside it.
export const WALLET_NOTICE_GRACE_MS = 400;

export interface WalletNoticeDeps {
  // The window of tab `tabId` when that tab is the active tab of its window;
  // undefined when it is not.
  activeWindowOf(tabId: number): Promise<number | undefined>;
  gate: { admit(origin: string): Promise<boolean> };
  // A fresh probe of the desktop: true when it answered and holds this
  // browser's pairing.
  ready(): Promise<boolean>;
  wait(ms: number): Promise<void>;
  // Put `notice` on the popup's card; the returned function takes it off.
  show(notice: WalletNotice): () => void;
  // The browser's action.openPopup, where it has one.
  openPopup?: (windowId: number) => Promise<void>;
}

// Open the popup for a `kind` request from `origin` in tab `tabId` (undefined:
// the sender named no tab) when it may; `settled` resolves once the request
// has its answer. True when it opened. The card's notice stays until then, so
// the person who clicks the icon instead sees it too. Never throws.
export async function showWalletNotice(
  deps: WalletNoticeDeps,
  origin: string,
  tabId: number | undefined,
  kind: WalletNoticeKind,
  settled: Promise<void>
): Promise<boolean> {
  try {
    if (tabId === undefined) {
      return false;
    }
    let answered = false;
    void settled.then(() => {
      answered = true;
    });
    await Promise.race([settled, deps.wait(WALLET_NOTICE_GRACE_MS)]);
    if (answered) {
      return false;
    }
    const windowId = await deps.activeWindowOf(tabId);
    if (windowId === undefined) {
      return false;
    }
    if (!(await deps.gate.admit(origin))) {
      return false;
    }
    if (!(await deps.ready()) || answered) {
      return false;
    }
    const clear = deps.show({ kind, origin });
    void settled.then(clear);
    if (!deps.openPopup) {
      return false;
    }
    await deps.openPopup(windowId);
    return true;
  } catch {
    return false;
  }
}
