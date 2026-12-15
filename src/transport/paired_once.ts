// Whether this browser has ever completed a pairing, kept in storage.local
// beside the instance id. The pairing key (auth_key_store.ts) cannot answer it:
// the browser may evict the key, and a person who paired once has the desktop
// app all the same. The popup's not-connected card reads it: someone who never
// paired may not have AirNox Wallet yet, so the card offers the download as a
// button; afterwards it is only a small link.
//
// Set once, never cleared. It says nothing of whether the pairing still holds.

import browser from 'webextension-polyfill';

const PAIRED_ONCE_KEY = 'airnox_paired_once';

export async function wasPairedOnce(): Promise<boolean> {
  const stored = await browser.storage.local.get(PAIRED_ONCE_KEY);
  return stored[PAIRED_ONCE_KEY] === true;
}

export async function markPairedOnce(): Promise<void> {
  await browser.storage.local.set({ [PAIRED_ONCE_KEY]: true });
}
