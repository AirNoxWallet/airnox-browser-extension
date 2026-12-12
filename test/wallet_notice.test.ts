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
import { walletRequestKind } from '../src/background/background_router';
import { WalletNotice, WalletNoticeKind } from '../src/protocol/bridge';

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
  // A page signing in a loop: held back. Each request is probed before the
  // origin's record is read, so the record is spent only on a popup that opens.
  for (let i = 0; i < 5; i++) {
    w.clock.t += 1_000;
    assert.equal(
      await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
      false
    );
  }
  assert.equal(w.pings.n, 6);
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

// ── a chain switch, an add-chain and a watch-asset ─────────────────────────

// The EVM requests that raise the popup besides a connect and a sign, with the
// card each one gets: a switch asks for a wallet, the others for a review.
const OTHER_ASKS: Array<[string, WalletNoticeKind]> = [
  ['wallet_switchEthereumChain', 'connect'],
  ['wallet_addEthereumChain', 'review'],
  ['wallet_watchAsset', 'review'],
];

// The kind the router gives `method`; the test fails here when it has none.
function kindOf(method: string): WalletNoticeKind {
  const kind = walletRequestKind(method);
  assert.notEqual(kind, undefined, `${method} has no kind`);
  return kind as WalletNoticeKind;
}

test('a chain switch, an add-chain and a watch-asset from the active tab open the popup on their cards', async () => {
  for (const [method, expected] of OTHER_ASKS) {
    const w = world();
    const req = pending();
    const kind = kindOf(method);
    assert.equal(kind, expected, method);
    assert.equal(
      await showWalletNotice(w.deps, A, FRONT_TAB, kind, req.settled),
      true,
      method
    );
    assert.deepEqual(w.opened, [WINDOW], method);
    assert.deepEqual(w.card.notice, { kind: expected, origin: A }, method);
    req.answer();
    await tick();
    assert.equal(w.card.notice, undefined, method);
  }
});

test('a connected site’s chain switch, answered within the moment, opens nothing', async () => {
  const w = world();
  const req = pending();
  req.answer();
  assert.equal(
    await showWalletNotice(
      w.deps,
      A,
      FRONT_TAB,
      kindOf('wallet_switchEthereumChain'),
      req.settled
    ),
    false
  );
  assert.deepEqual(w.opened, []);
  assert.equal(w.pings.n, 0);
  assert.equal(w.card.notice, undefined);
});

test('a switch, an add-chain or a watch-asset from a background tab or another window opens nothing there', async () => {
  const OTHER_TAB = 9;
  const OTHER_WINDOW = 4;
  for (const [method] of OTHER_ASKS) {
    const w = world({
      activeWindowOf: (tabId) =>
        Promise.resolve(tabId === OTHER_TAB ? OTHER_WINDOW : undefined),
    });
    const kind = kindOf(method);
    assert.equal(
      await showWalletNotice(w.deps, A, BACK_TAB, kind, pending().settled),
      false,
      method
    );
    assert.equal(
      await showWalletNotice(w.deps, A, FRONT_TAB, kind, pending().settled),
      false,
      method
    );
    assert.deepEqual(w.opened, [], method);
    assert.equal(
      await showWalletNotice(w.deps, A, OTHER_TAB, kind, pending().settled),
      true,
      method
    );
    assert.deepEqual(w.opened, [OTHER_WINDOW], method);
  }
});

test('one origin’s 30 seconds hold across a connect, a switch, a sign and a review', async () => {
  const w = world();
  const methods = [
    'eth_requestAccounts',
    'wallet_switchEthereumChain',
    'personal_sign',
    'wallet_addEthereumChain',
    'wallet_watchAsset',
  ];
  const opened: boolean[] = [];
  for (const method of methods) {
    w.clock.t += 1_000;
    opened.push(
      await showWalletNotice(
        w.deps,
        A,
        FRONT_TAB,
        kindOf(method),
        pending().settled
      )
    );
  }
  assert.deepEqual(opened, [true, false, false, false, false]);
  w.clock.t += WALLET_NOTICE_COOLDOWN_MS;
  assert.equal(
    await showWalletNotice(
      w.deps,
      A,
      FRONT_TAB,
      kindOf('wallet_watchAsset'),
      pending().settled
    ),
    true
  );
  assert.deepEqual(w.card.notice, { kind: 'review', origin: A });
});

// ── the origin's record is spent only on a popup that opens ────────────────

test('a desktop not ready, or a request answered while it is probed, spends none of the origin’s 30 seconds', async () => {
  let ready = false;
  const answeredInProbe = pending();
  let answerInProbe = false;
  const w = world({
    ready: () => {
      if (answerInProbe) {
        answeredInProbe.answer();
      }
      return Promise.resolve(ready);
    },
  });
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'sign', pending().settled),
    false
  );
  ready = true;
  answerInProbe = true;
  assert.equal(
    await showWalletNotice(
      w.deps,
      A,
      FRONT_TAB,
      'review',
      answeredInProbe.settled
    ),
    false
  );
  answerInProbe = false;
  // Neither spent the record: the next request from the origin opens it.
  assert.equal(
    await showWalletNotice(w.deps, A, FRONT_TAB, 'connect', pending().settled),
    true
  );
  assert.deepEqual(w.opened, [WINDOW]);
});

// ── a page that went away ───────────────────────────────────────────────────

test('a request whose page went away opens nothing and spends nothing', async () => {
  const w = world();
  // Gone within the moment: not even a probe.
  assert.equal(
    await showWalletNotice(
      w.deps,
      A,
      FRONT_TAB,
      'review',
      pending().settled,
      () => false
    ),
    false
  );
  assert.equal(w.pings.n, 0);
  // Gone while the desktop is probed.
  let open = true;
  const probing = world({
    ready: () => {
      open = false;
      return Promise.resolve(true);
    },
  });
  assert.equal(
    await showWalletNotice(
      probing.deps,
      A,
      FRONT_TAB,
      'sign',
      pending().settled,
      () => open
    ),
    false
  );
  assert.deepEqual(probing.opened, []);
  assert.equal(probing.card.notice, undefined);
  // Neither used the origin's cooldown.
  assert.equal(
    await showWalletNotice(
      w.deps,
      A,
      FRONT_TAB,
      'connect',
      pending().settled,
      () => true
    ),
    true
  );
  assert.deepEqual(w.opened, [WINDOW]);
});
