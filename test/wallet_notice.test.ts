import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAIRING_PROMPT_COOLDOWN_MS,
  PairingPromptGate,
  PromptRecord,
} from '../src/background/pairing_prompt';
import {
  WALLET_NOTICE_COOLDOWN_MS,
  WALLET_NOTICE_GRACE_MS,
  WalletNoticeDeps,
  showWalletNotice,
} from '../src/background/wallet_notice';
import { WalletNotice } from '../src/protocol/bridge';

const A = 'https://a.app';
const B = 'https://b.app';
const FRONT_TAB = 7;
const BACK_TAB = 8;
const WINDOW = 3;

// A gate over an in-memory record, on a clock the test moves.
function memoryGate(
  clock: { t: number },
  cooldownMs: number
): PairingPromptGate {
  let record: PromptRecord = {};
  return new PairingPromptGate(
    {
      load: () => Promise.resolve({ ...record }),
      save: (r) => {
        record = { ...r };
        return Promise.resolve();
      },
    },
    () => clock.t,
    cooldownMs
  );
}

// A request that has no answer yet, and the means to give it one.
function pending(): { settled: Promise<void>; answer: () => void } {
  let answer: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return { settled, answer };
}

// A worker as the decision sees it: tab 7 in front of window 3 and tab 8
// behind it, a desktop that is ready or not, a wait that returns at once
// (and records how long it was asked for), the card's notice, and an
// openPopup that records the window it was asked for.
function world(overrides: Partial<WalletNoticeDeps> = {}, ready = true) {
  const clock = { t: 1_000_000 };
  const opened: number[] = [];
  const pings = { n: 0 };
  const waits: number[] = [];
  const card: { notice: WalletNotice | undefined } = { notice: undefined };
  const deps: WalletNoticeDeps = {
    activeWindowOf: (tabId) =>
      Promise.resolve(tabId === FRONT_TAB ? WINDOW : undefined),
    gate: memoryGate(clock, WALLET_NOTICE_COOLDOWN_MS),
    ready: () => {
      pings.n++;
      return Promise.resolve(ready);
    },
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    show: (notice) => {
      card.notice = notice;
      return () => {
        if (card.notice === notice) {
          card.notice = undefined;
        }
      };
    },
    openPopup: (windowId) => {
      opened.push(windowId);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { deps, opened, pings, waits, card, clock };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('a connect from the active tab opens the popup in its window, on the connect card', async () => {
  const w = world();
  const req = pending();
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'connect', req.settled),
    true
  );
  assert.deepEqual(w.opened, [WINDOW]);
  assert.deepEqual(w.waits, [WALLET_NOTICE_GRACE_MS]);
  assert.equal(w.pings.n, 1);
  assert.deepEqual(w.card.notice, { kind: 'connect', origin: A });
});

test('a sign request opens it on the sign card, which goes once the request has its answer', async () => {
  const w = world();
  const req = pending();
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', req.settled),
    true
  );
  assert.deepEqual(w.card.notice, { kind: 'sign', origin: A });
  req.answer();
  await tick();
  assert.equal(w.card.notice, undefined);
});

test('a request from a background tab, or with no tab, opens nothing and costs no probe', async () => {
  const w = world();
  assert.equal(
    await showWalletNotice(w.deps, A, BACK_TAB, 'sign', pending().settled),
    false
  );
  assert.equal(
    await showWalletNotice(w.deps, A, undefined, 'sign', pending().settled),
    false
  );
  assert.deepEqual(w.opened, []);
  assert.equal(w.pings.n, 0);
  assert.equal(w.card.notice, undefined);
  // The background tab used none of the origin's cooldown.
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    true
  );
});

test('a tab in another window opens the popup in that window only', async () => {
  const OTHER_TAB = 9;
  const OTHER_WINDOW = 4;
  const w = world({
    activeWindowOf: (tabId) =>
      Promise.resolve(tabId === OTHER_TAB ? OTHER_WINDOW : undefined),
  });
  assert.equal(
    await showWalletNotice(w.deps, A, OTHER_TAB, 'sign', pending().settled),
    true
  );
  assert.deepEqual(w.opened, [OTHER_WINDOW]);
});

test('an origin raises it at most once per 30 seconds; another origin is not held back', async () => {
  const w = world();
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    true
  );
  // A page signing in a loop: held back, and no probe for it either.
  for (let i = 0; i < 5; i++) {
    w.clock.t += 1_000;
    assert.equal(
      await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
      false
    );
  }
  assert.equal(w.pings.n, 1);
  assert.equal(
    await showWalletNotice(w.deps, B, FRONT_TAB, 'connect', pending().settled),
    true
  );
  w.clock.t += WALLET_NOTICE_COOLDOWN_MS;
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    true
  );
  assert.deepEqual(w.opened, [WINDOW, WINDOW, WINDOW]);
});

test('the 30 second record is not the not-connected popup’s 5 minute one', () => {
  assert.equal(WALLET_NOTICE_COOLDOWN_MS, 30_000);
  assert.notEqual(WALLET_NOTICE_COOLDOWN_MS, PAIRING_PROMPT_COOLDOWN_MS);
});

test('a request answered within the moment opens nothing and uses no cooldown', async () => {
  const w = world();
  const req = pending();
  req.answer();
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'connect', req.settled),
    false
  );
  assert.equal(w.pings.n, 0);
  assert.equal(w.card.notice, undefined);
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'connect', pending().settled),
    true
  );
});

test('a request answered while the desktop is probed opens nothing', async () => {
  const req = pending();
  const w = world({
    ready: () => {
      req.answer();
      return Promise.resolve(true);
    },
  });
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', req.settled),
    false
  );
  assert.deepEqual(w.opened, []);
  assert.equal(w.card.notice, undefined);
});

test('a desktop that is not reachable or not paired leaves the popup to its own cards', async () => {
  const w = world({}, false);
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    false
  );
  assert.equal(w.pings.n, 1);
  assert.deepEqual(w.opened, []);
  assert.equal(w.card.notice, undefined);
});

test('a browser without openPopup keeps the card for a click, and a failure never throws', async () => {
  const w = world({ openPopup: undefined });
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    false
  );
  assert.deepEqual(w.card.notice, { kind: 'sign', origin: A });

  const refused = world({
    openPopup: () => Promise.reject(new Error('no focused window')),
  });
  assert.equal(
    await showWalletNotice(
      refused.deps,
      A,
      FRONT_TAB,
      'sign',
      pending().settled
    ),
    false
  );
  const broken = world({
    activeWindowOf: () => Promise.reject(new Error('no such tab')),
  });
  assert.equal(
    await showWalletNotice(
      broken.deps,
      A,
      FRONT_TAB,
      'sign',
      pending().settled
    ),
    false
  );
});

test('a newer request’s card is not taken off by an older one’s answer', async () => {
  const w = world();
  const older = pending();
  const newer = pending();
  await showWalletNotice(w.deps, A, FRONT_TAB, 'connect', older.settled);
  await showWalletNotice(w.deps, B, FRONT_TAB, 'sign', newer.settled);
  older.answer();
  await tick();
  assert.deepEqual(w.card.notice, { kind: 'sign', origin: B });
});
