// When a dApp's connect that could not reach the desktop may raise the toolbar
// popup. The popup says what is wrong and what to do; a page that connects
// again and again (on every load, on a timer), or from a tab the person is not
// looking at, must not put it in front of them again and again. So it opens
// only for a connect from the active tab of its window, in that window, and
// for an origin at most once per cooldown: the gate the pairing window uses
// (pairing_prompt.ts), over a record of its own. The gate is asked before the
// desktop is probed, so a held-back connect costs no probe either. Where the
// popup does not open, the tab's badge and title say the state, and the same
// card shows when the person clicks the icon.
//
// Pure: the worker injects the tab lookup, the gate, the probe and openPopup.

export interface UnreachablePopupDeps {
  // The window of tab `tabId` when that tab is the active tab of its window;
  // undefined when it is not.
  activeWindowOf(tabId: number): Promise<number | undefined>;
  gate: { admit(origin: string): Promise<boolean> };
  // A fresh probe of the desktop: true when it answered.
  reachable(): Promise<boolean>;
  // The browser's action.openPopup, where it has one.
  openPopup?: (windowId: number) => Promise<void>;
}

// Open the popup for a connect from `origin` in tab `tabId` (undefined: the
// sender named no tab) when it may; true when it opened. Never throws: a popup
// that cannot open leaves the badge to say it.
export async function showUnreachablePopup(
  deps: UnreachablePopupDeps,
  origin: string,
  tabId: number | undefined
): Promise<boolean> {
  try {
    if (tabId === undefined) {
      return false;
    }
    const windowId = await deps.activeWindowOf(tabId);
    if (windowId === undefined) {
      return false;
    }
    if (!(await deps.gate.admit(origin))) {
      return false;
    }
    // A connect that only timed out on a desktop that is running opens nothing.
    if (await deps.reachable()) {
      return false;
    }
    if (!deps.openPopup) {
      return false;
    }
    await deps.openPopup(windowId);
    return true;
  } catch {
    return false;
  }
}
