import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PairingWindow,
  PairingWindowCreateData,
  PairingWindowRecord,
  WindowBounds,
  pairingWindowCreateData,
  createPairingWindow,
  readPairingWindowRecord,
} from '../src/background/pairing_window';
import { PAIRING_WINDOW } from '../src/protocol/bridge';

const A = 'https://a.app';

// The browser's windows as the worker sees them: ids it created, which of them
// are still open, and every create / focus it was asked for.
function browserWindows() {
  const state = {
    nextId: 10,
    open: new Set<number>(),
    creates: [] as (string | undefined)[],
    focuses: [] as number[],
    closes: [] as number[],
    failCreate: false,
  };
  const ops = {
    focus: (id: number) => {
      state.focuses.push(id);
      return Promise.resolve(state.open.has(id));
    },
    create: (origin: string | undefined) => {
      if (state.failCreate) {
        return Promise.reject(new Error('no window'));
      }
      state.creates.push(origin);
      const id = state.nextId++;
      state.open.add(id);
      return Promise.resolve(id);
    },
    close: (id: number) => {
      state.closes.push(id);
      state.open.delete(id);
      return Promise.resolve();
    },
  };
  return { state, ops };
}

// storage.session: it outlives the worker, so a worker restart is a new
// PairingWindow over the same store.
function sessionStore() {
  const held: { value: unknown } = { value: undefined };
  return {
    held,
    store: {
      load: () => Promise.resolve(held.value),
      save: (r: PairingWindowRecord | undefined) => {
        held.value = r === undefined ? undefined : { ...r };
        return Promise.resolve();
      },
    },
  };
}

test('a second open focuses the pairing window instead of opening another', async () => {
  const { state, ops } = browserWindows();
  const { store } = sessionStore();
  const win = new PairingWindow(store, ops);
  await win.open(A);
  await win.open(A);
  assert.deepEqual(state.creates, [A]);
  assert.deepEqual(state.focuses, [10]);
});

test('the toolbar Pair focuses the window a dApp opened, keeping its dApp', async () => {
  const { state, ops } = browserWindows();
  const { store, held } = sessionStore();
  const win = new PairingWindow(store, ops);
  await win.open(A); // a dApp's connect
  await win.open(undefined); // the toolbar popup's Pair
  assert.deepEqual(state.creates, [A]);
  assert.deepEqual(state.focuses, [10]);
  assert.deepEqual(held.value, { id: 10, origin: A, paired: false });
});

test('a window opened from the toolbar names no dApp', async () => {
  const { state, ops } = browserWindows();
  const { store, held } = sessionStore();
  await new PairingWindow(store, ops).open(undefined);
  assert.deepEqual(state.creates, [undefined]);
  assert.deepEqual(held.value, { id: 10, paired: false });
});

test('the open window is still focused, not duplicated, after a worker restart', async () => {
  const { state, ops } = browserWindows();
  const { store } = sessionStore();
  await new PairingWindow(store, ops).open(A);
  // The worker is evicted; a new one starts with nothing in memory.
  const restarted = new PairingWindow(store, ops);
  await restarted.open(undefined);
  assert.deepEqual(state.creates, [A]);
  assert.deepEqual(state.focuses, [10]);
});

test('a window that is gone is replaced by a new one', async () => {
  const { state, ops } = browserWindows();
  const { store, held } = sessionStore();
  const win = new PairingWindow(store, ops);
  await win.open(A);
  state.open.delete(10); // closed while no worker was there to hear it
  await win.open(undefined);
  assert.deepEqual(state.creates, [A, undefined]);
  assert.deepEqual(held.value, { id: 11, paired: false });
});

test('opens in the same tick open one window', async () => {
  const { state, ops } = browserWindows();
  const { store } = sessionStore();
  const win = new PairingWindow(store, ops);
  await Promise.all([win.open(A), win.open(undefined), win.open(A)]);
  assert.deepEqual(state.creates, [A]);
});

test('closing the window reports its dApp and whether it paired, also after a restart', async () => {
  const { ops } = browserWindows();
  const { store, held } = sessionStore();
  const win = new PairingWindow(store, ops);
  await win.open(A);
  assert.equal(await win.removed(99), undefined, 'not the pairing window');
  assert.deepEqual(held.value, { id: 10, origin: A, paired: false });

  const restarted = new PairingWindow(store, ops);
  assert.deepEqual(await restarted.removed(10), {
    id: 10,
    origin: A,
    paired: false,
  });
  assert.equal(held.value, undefined);
  assert.equal(await restarted.removed(10), undefined, 'reported once');
});

test('a completed pairing is kept with the window, so its close is no decline', async () => {
  const { ops } = browserWindows();
  const { store } = sessionStore();
  await new PairingWindow(store, ops).open(A);
  await new PairingWindow(store, ops).paired(10);
  const closed = await new PairingWindow(store, ops).removed(10);
  assert.equal(closed?.paired, true);
});

test('a pairing page in another window marks nothing', async () => {
  const { ops } = browserWindows();
  const { store, held } = sessionStore();
  const win = new PairingWindow(store, ops);
  await win.open(A);
  await win.paired(42);
  await win.paired(undefined);
  assert.deepEqual(held.value, { id: 10, origin: A, paired: false });
});

test('a window that paired is closed and a fresh one opens, never brought back', async () => {
  const { state, ops } = browserWindows();
  const { store, held } = sessionStore();
  await new PairingWindow(store, ops).open(A);
  await new PairingWindow(store, ops).paired(10);
  // The desktop dropped the pairing; after a worker restart the person
  // presses Pair in the toolbar.
  const restarted = new PairingWindow(store, ops);
  await restarted.open(undefined);
  assert.deepEqual(state.focuses, []);
  assert.deepEqual(state.closes, [10]);
  assert.deepEqual(state.creates, [A, undefined]);
  assert.deepEqual(held.value, { id: 11, paired: false });
  // The paired window's close, heard afterwards, is not the new one's.
  assert.equal(await restarted.removed(10), undefined);
  assert.deepEqual(held.value, { id: 11, paired: false });
});

test('a failed create opens nothing and the next open tries again', async () => {
  const { state, ops } = browserWindows();
  const { store, held } = sessionStore();
  const win = new PairingWindow(store, ops);
  state.failCreate = true;
  await assert.rejects(win.open(A));
  assert.equal(held.value, undefined);
  state.failCreate = false;
  await win.open(A);
  assert.deepEqual(state.creates, [A]);
});

test('a record read back from storage is untrusted in shape', () => {
  assert.deepEqual(readPairingWindowRecord({ id: 3, paired: false }), {
    id: 3,
    paired: false,
  });
  assert.deepEqual(
    readPairingWindowRecord({ id: 3, origin: A, paired: true }),
    {
      id: 3,
      origin: A,
      paired: true,
    }
  );
  for (const junk of [
    undefined,
    null,
    7,
    'x',
    [],
    {},
    { id: '3', paired: false },
    { id: 1.5, paired: false },
    { id: Number.NaN, paired: false },
    { id: 3 },
    { id: 3, paired: 'yes' },
    { id: 3, origin: 4, paired: false },
  ]) {
    assert.equal(
      readPairingWindowRecord(junk),
      undefined,
      JSON.stringify(junk)
    );
  }
});

const PAGE = 'chrome-extension://id/src/popup/pairing.html';

const hasNoPosition = (data: PairingWindowCreateData, what: string) => {
  assert.equal('left' in data, false, what);
  assert.equal('top' in data, false, what);
};

test('the pairing window opens at its larger size', () => {
  assert.deepEqual(PAIRING_WINDOW, { type: 'popup', width: 520, height: 440 });
  const data = pairingWindowCreateData(PAGE, undefined);
  assert.deepEqual(data, { url: PAGE, type: 'popup', width: 520, height: 440 });
});

test('the pairing window is centred over the browser window in front', () => {
  // (1600 - 520) / 2 = 540, (1000 - 440) / 2 = 280.
  assert.deepEqual(
    pairingWindowCreateData(PAGE, {
      left: 100,
      top: 50,
      width: 1600,
      height: 1000,
    }),
    { url: PAGE, type: 'popup', width: 520, height: 440, left: 640, top: 330 }
  );
  // An odd remainder rounds down to a whole pixel.
  const odd = pairingWindowCreateData(PAGE, {
    left: 0,
    top: 0,
    width: 1601,
    height: 1001,
  });
  assert.equal(odd.left, 540);
  assert.equal(odd.top, 280);
  // A maximised window on Windows starts 8 px before the screen's origin.
  const maximised = pairingWindowCreateData(PAGE, {
    left: -8,
    top: -8,
    width: 1936,
    height: 1056,
  });
  assert.equal(maximised.left, 700);
  assert.equal(maximised.top, 300);
});

test('a browser window smaller than the pairing window gives no position', () => {
  for (const over of [
    { left: 30, top: 40, width: 300, height: 200 },
    { left: 1600, top: 850, width: 300, height: 200 },
    { left: 30, top: 40, width: 519, height: 1000 },
    { left: 30, top: 40, width: 1600, height: 439 },
  ]) {
    const data = pairingWindowCreateData(PAGE, over);
    hasNoPosition(data, JSON.stringify(over));
    assert.equal(data.width, 520);
    assert.equal(data.height, 440);
  }
  // Exactly the pairing window's size: it lands on the browser window.
  const same = pairingWindowCreateData(PAGE, {
    left: 30,
    top: 40,
    width: 520,
    height: 440,
  });
  assert.equal(same.left, 30);
  assert.equal(same.top, 40);
});

test('a window that is not a normal browser window gives no position', () => {
  for (const type of ['popup', 'panel', 'app', 'devtools']) {
    hasNoPosition(
      pairingWindowCreateData(PAGE, {
        type,
        left: 100,
        top: 50,
        width: 1600,
        height: 1000,
      }),
      type
    );
  }
  const normal = pairingWindowCreateData(PAGE, {
    type: 'normal',
    left: 100,
    top: 50,
    width: 1600,
    height: 1000,
  });
  assert.equal(normal.left, 640);
  assert.equal(normal.top, 330);
});

test('with no usable bounds the pairing window carries no position', () => {
  const unusable: (WindowBounds | undefined)[] = [
    undefined,
    {},
    { left: 1, top: 2, width: 800 },
    { top: 2, width: 800, height: 600 },
    { left: Number.NaN, top: 0, width: 800, height: 600 },
    { left: 0, top: 0, width: Number.POSITIVE_INFINITY, height: 600 },
    { left: 0.5, top: 0, width: 800, height: 600 },
    { left: 0, top: 0, width: 0, height: 600 },
    { left: 0, top: 0, width: 800, height: -600 },
    { left: '0', top: 0, width: 800, height: 600 } as unknown as WindowBounds,
    // Before the screen's origin: a screen left of or above the primary one.
    { left: -1920, top: 0, width: 1920, height: 1080 },
    { left: 0, top: -1080, width: 1920, height: 1080 },
    { left: -8, top: -8, width: 400, height: 300 },
  ];
  for (const over of unusable) {
    const data = pairingWindowCreateData(PAGE, over);
    hasNoPosition(data, JSON.stringify(over));
    assert.equal(data.url, PAGE);
    assert.equal(data.width, 520);
    assert.equal(data.height, 440);
  }
});

test('a position is never negative and always starts on the browser window', () => {
  const starts = [-40, -8, 0, 1, 7, 333, 2000];
  const sizes = [1, 200, 519, 520, 521, 1000, 2561];
  for (const left of starts) {
    for (const top of starts) {
      for (const width of sizes) {
        for (const height of sizes) {
          const over = { left, top, width, height };
          const data = pairingWindowCreateData(PAGE, over);
          if (data.left === undefined || data.top === undefined) {
            hasNoPosition(data, JSON.stringify(over));
            continue;
          }
          const what = JSON.stringify({ over, data });
          assert.ok(Number.isSafeInteger(data.left), what);
          assert.ok(Number.isSafeInteger(data.top), what);
          assert.ok(data.left >= 0 && data.top >= 0, what);
          // Inside the browser window, whole.
          assert.ok(data.left >= left, what);
          assert.ok(data.left + data.width <= left + width, what);
          assert.ok(data.top >= top, what);
          assert.ok(data.top + data.height <= top + height, what);
        }
      }
    }
  }
});

// The worker's windows API for createPairingWindow: what the browser window in
// front reads as, every filter and create it was asked for, and the creates it
// refuses.
function placementOps(front: () => Promise<WindowBounds>, refuse = 0) {
  const state = {
    filters: [] as unknown[],
    creates: [] as PairingWindowCreateData[],
    refuse,
  };
  const ops = {
    lastFocused: (filter: unknown) => {
      state.filters.push(filter);
      return front();
    },
    create: (data: PairingWindowCreateData) => {
      state.creates.push(data);
      if (state.refuse > 0) {
        state.refuse--;
        return Promise.reject(new Error('Invalid value for bounds'));
      }
      return Promise.resolve(state.creates.length);
    },
  };
  return { state, ops };
}

const FRONT = { type: 'normal', left: 100, top: 50, width: 1600, height: 1000 };
const UNPLACED = { url: PAGE, type: 'popup', width: 520, height: 440 };

test('the worker reads only normal browser windows, and centres over the one in front', async () => {
  const { state, ops } = placementOps(() => Promise.resolve(FRONT));
  assert.equal(await createPairingWindow(PAGE, ops), 1);
  assert.deepEqual(state.filters, [{ windowTypes: ['normal'] }]);
  assert.deepEqual(state.creates, [{ ...UNPLACED, left: 640, top: 330 }]);
});

test('a failed read of the window in front opens the window with no position', async () => {
  for (const front of [
    () => Promise.reject(new Error('no window')),
    () => Promise.resolve({}),
  ]) {
    const { state, ops } = placementOps(front);
    assert.equal(await createPairingWindow(PAGE, ops), 1);
    assert.deepEqual(state.creates, [UNPLACED]);
  }
});

test('a refused positioned window is asked for once more with no position', async () => {
  const { state, ops } = placementOps(() => Promise.resolve(FRONT), 1);
  assert.equal(await createPairingWindow(PAGE, ops), 2);
  assert.deepEqual(state.creates, [
    { ...UNPLACED, left: 640, top: 330 },
    UNPLACED,
  ]);
});

test('a refused window with no position is not asked for again', async () => {
  const { state, ops } = placementOps(() => Promise.resolve({}), 1);
  await assert.rejects(createPairingWindow(PAGE, ops), /Invalid value/);
  assert.deepEqual(state.creates, [UNPLACED]);
  // Both refused: the second refusal is the caller's.
  const twice = placementOps(() => Promise.resolve(FRONT), 2);
  await assert.rejects(createPairingWindow(PAGE, twice.ops), /Invalid value/);
  assert.equal(twice.state.creates.length, 2);
});
