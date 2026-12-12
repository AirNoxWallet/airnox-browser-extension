// The one pairing window. Two paths open the pairing page: a dApp's connect that
// finds no pairing (it names the dApp), and the Pair in the toolbar popup's
// Pairing row (it names none). Both come here, so there is never a second
// window: a second window's Pair would ask the desktop for a code while the
// first attempt's code is still shown there, and the desktop answers that with
// RequestPending, which reads to the person as if something were wrong with
// this browser. An open window is focused instead, keeping the dApp it names
// and the attempt it holds; the desktop's code dialog may have opened behind
// the browser, and the window is where the person types that code.
//
// The window outlives the worker that opened it (an MV3 worker is evicted after
// about 30 s idle), so the record of it lives in storage.session rather than in
// worker memory: a restarted worker still focuses it, and still knows, when it
// closes, which dApp it named and whether it paired. storage.session is cleared
// when the browser or the extension restarts, which closes the window too, and
// window ids are not reused within a browser session, so a record never names
// another window. (runtime.getContexts could find the page instead, but it
// cannot say whether the window paired, so the record would be needed anyway.)
//
// Pure: the worker passes the storage and the windows API in, so it is
// unit-tested.

import { PAIRING_WINDOW } from '../protocol/bridge';

// The open pairing window: its browser window id, the dApp whose connect opened
// it (none when the toolbar did), and whether a pairing completed in it.
export interface PairingWindowRecord {
  id: number;
  origin?: string;
  paired: boolean;
}

export interface PairingWindowStore {
  load(): Promise<unknown>;
  save(record: PairingWindowRecord | undefined): Promise<void>;
}

export interface PairingWindowOps {
  // Bring the window to the front; false when there is no such window.
  focus(id: number): Promise<boolean>;
  // Open the pairing page in a new window, naming `origin`; its id.
  create(origin: string | undefined): Promise<number>;
  // Close the window; a window already gone is no error.
  close(id: number): Promise<void>;
}

// A record read back from storage is untrusted in shape: anything that is not
// exactly a record reads as no window, and the next open creates one.
export const readPairingWindowRecord = (
  raw: unknown
): PairingWindowRecord | undefined => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const { id, origin, paired } = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(id) || typeof paired !== 'boolean') {
    return undefined;
  }
  if (origin !== undefined && typeof origin !== 'string') {
    return undefined;
  }
  return origin === undefined
    ? { id: id as number, paired }
    : { id: id as number, origin, paired };
};

export class PairingWindow {
  // One step at a time: two opens in the same tick must not both find no
  // window before either recorded the one it created.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: PairingWindowStore,
    private readonly ops: PairingWindowOps
  ) {}

  // Focus the open pairing window, or open one naming `origin`. An open
  // window keeps the dApp it names: the attempt in it is that one's. A window
  // that has paired is never brought back: it shows only that it paired, and
  // a new open means a new pairing is wanted (the person's Pair again, or a
  // dApp's connect after the desktop dropped the pairing), so it is closed and
  // a fresh one opens.
  open(origin: string | undefined): Promise<void> {
    return this.serial(async () => {
      const open = readPairingWindowRecord(await this.store.load());
      if (open !== undefined) {
        if (open.paired) {
          // Its close, heard after this step, matches no record: it is
          // neither a decline nor the end of an attempt.
          await this.ops.close(open.id).catch(() => undefined);
        } else if (await this.ops.focus(open.id)) {
          return;
        }
      }
      // Gone (closed while no worker heard it), paired, or never opened. A
      // create that fails records nothing, so the next open tries again.
      const id = await this.ops.create(origin);
      await this.store.save(
        origin === undefined
          ? { id, paired: false }
          : { id, origin, paired: false }
      );
    });
  }

  // A pairing completed in the window `windowId` (the sender's): when that is
  // the pairing window, its close is not a decline. A pairing page in any other
  // window (a tab the person opened by its URL) marks nothing: the pairing
  // window may still hold an attempt of its own.
  paired(windowId: number | undefined): Promise<void> {
    return this.serial(async () => {
      const open = readPairingWindowRecord(await this.store.load());
      if (open !== undefined && open.id === windowId) {
        await this.store.save({ ...open, paired: true });
      }
    });
  }

  // A browser window closed. When it was the pairing window, its record, once;
  // otherwise undefined.
  removed(windowId: number): Promise<PairingWindowRecord | undefined> {
    return this.serial(async () => {
      const open = readPairingWindowRecord(await this.store.load());
      if (open === undefined || open.id !== windowId) {
        return undefined;
      }
      await this.store.save(undefined);
      return open;
    });
  }

  // A failed step rejects for its caller only; the next step still runs.
  private serial<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

// A browser window as windows.getLastFocused gives it: its type, and its
// bounds. Any bound may be missing: a browser need not know where its window
// is (Firefox under some window managers).
export interface WindowBounds {
  type?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

// What the worker passes to windows.create for the pairing window.
export interface PairingWindowCreateData {
  url: string;
  type: 'popup';
  width: number;
  height: number;
  left?: number;
  top?: number;
}

// The window's start on one axis: centred over the span from `start` of
// `length`, which is at least `size`.
const centredStart = (start: number, length: number, size: number): number =>
  start + Math.floor((length - size) / 2);

// The pairing window, centred over the browser window `over` (the one the
// person last had in front), whose page is `url`. It then lies inside that
// window, so it is on screen whenever that window is. With no bounds, or
// bounds that are not whole numbers, it carries no position and the browser
// places it as it would any new window; so it does over a window that is not
// a normal browser window (a popup a page opened can be sized and moved by
// that page, which would then choose where the pairing window lands), over a
// window smaller than the pairing window on either axis, and at a start
// before the screen's origin (a browser window on a screen left of or above
// the primary one): a position the window manager may not honour is not
// worth a window off screen.
export const pairingWindowCreateData = (
  url: string,
  over: WindowBounds | undefined
): PairingWindowCreateData => {
  const data: PairingWindowCreateData = { url, ...PAIRING_WINDOW };
  if (over === undefined) {
    return data;
  }
  const { type, left, top, width, height } = over;
  if (
    (type !== undefined && type !== 'normal') ||
    !Number.isSafeInteger(left) ||
    !Number.isSafeInteger(top) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    (width as number) < data.width ||
    (height as number) < data.height
  ) {
    return data;
  }
  const x = centredStart(left as number, width as number, data.width);
  const y = centredStart(top as number, height as number, data.height);
  if (x < 0 || y < 0) {
    return data;
  }
  return { ...data, left: x, top: y };
};

// The filter the worker reads the browser window in front with: normal
// browser windows only, never a popup a page opened. Chrome applies it;
// Firefox ignores it on getLastFocused (with a console warning), so the
// type check in pairingWindowCreateData is what keeps a page's popup out
// there: keep both.
export interface NormalWindowsFilter {
  windowTypes: 'normal'[];
}

export interface PairingWindowCreateOps<T> {
  // windows.getLastFocused, given the filter.
  lastFocused(filter: NormalWindowsFilter): Promise<WindowBounds>;
  // windows.create.
  create(data: PairingWindowCreateData): Promise<T>;
}

// Open the pairing page `url` in its window, centred over the normal browser
// window in front. When that read fails, the window opens with no position;
// and when the browser refuses a positioned window (Chromium refuses bounds
// less than half on a screen), it is asked once more with no position, so a
// position never costs the person the window.
export const createPairingWindow = async <T>(
  url: string,
  ops: PairingWindowCreateOps<T>
): Promise<T> => {
  const over = await ops.lastFocused({ windowTypes: ['normal'] }).then(
    (bounds) => bounds,
    () => undefined
  );
  const data = pairingWindowCreateData(url, over);
  if (data.left === undefined) {
    return ops.create(data);
  }
  return ops
    .create(data)
    .catch(() => ops.create(pairingWindowCreateData(url, undefined)));
};
