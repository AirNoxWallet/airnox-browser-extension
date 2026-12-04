import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAIRING_PROMPT_COOLDOWN_MS,
  PairingPromptGate,
  PromptRecord,
} from '../src/background/pairing_prompt';
import {
  UnreachablePopupDeps,
  showUnreachablePopup,
} from '../src/background/unreachable_popup';

const A = 'https://a.app';
const B = 'https://b.app';
const FRONT_TAB = 7;
const BACK_TAB = 8;
const WINDOW = 3;

// A worker as the decision sees it: a clock, a gate over an in-memory record,
// a desktop that is reachable or not, tab 7 in front of window 3 and tab 8
// behind it, and an openPopup that records the window it was asked for.
function world(
  overrides: Partial<UnreachablePopupDeps> = {},
  reachable = false
): {
  deps: UnreachablePopupDeps;
  opened: number[];
  pings: { n: number };
  clock: { t: number };
} {
  const clock = { t: 1_000_000 };
  let record: PromptRecord = {};
  const gate = new PairingPromptGate(
    {
      load: () => Promise.resolve({ ...record }),
      save: (r) => {
        record = { ...r };
        return Promise.resolve();
      },
    },
    () => clock.t
  );
  const opened: number[] = [];
  const pings = { n: 0 };
  const deps: UnreachablePopupDeps = {
    activeWindowOf: (tabId) =>
      Promise.resolve(tabId === FRONT_TAB ? WINDOW : undefined),
    gate,
    reachable: () => {
      pings.n++;
      return Promise.resolve(reachable);
    },
    openPopup: (windowId) => {
      opened.push(windowId);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { deps, opened, pings, clock };
}

test('a connect from the front tab with no desktop opens the popup once, in that tab’s window', async () => {
  const { deps, opened } = world();
  assert.equal(await showUnreachablePopup(deps, A, FRONT_TAB), true);
  assert.deepEqual(opened, [WINDOW]);
});

test('a desktop that answers the fresh probe opens nothing', async () => {
  const { deps, opened, pings } = world({}, true);
  assert.equal(await showUnreachablePopup(deps, A, FRONT_TAB), false);
  assert.equal(pings.n, 1);
  assert.deepEqual(opened, []);
});

test('an openPopup that rejects, or a browser without it, throws nothing', async () => {
  const rejecting = world({
    openPopup: () => Promise.reject(new Error('no user gesture')),
  });
  assert.equal(await showUnreachablePopup(rejecting.deps, A, FRONT_TAB), false);
  const throwing = world({
    openPopup: () => {
      throw new Error('not a function of this browser');
    },
  });
  assert.equal(await showUnreachablePopup(throwing.deps, A, FRONT_TAB), false);
  const missing = world({ openPopup: undefined });
  assert.equal(await showUnreachablePopup(missing.deps, A, FRONT_TAB), false);
});

test('connects from one origin inside the cooldown open one popup; another origin opens its own; after the cooldown, again', async () => {
  const { deps, opened, pings, clock } = world();
  for (let i = 0; i < 5; i++) {
    await showUnreachablePopup(deps, A, FRONT_TAB);
    clock.t += 10_000;
  }
  assert.deepEqual(opened, [WINDOW]);
  // A held-back connect does not even probe the desktop again.
  assert.equal(pings.n, 1);

  assert.equal(await showUnreachablePopup(deps, B, FRONT_TAB), true);
  assert.equal(opened.length, 2);

  clock.t += PAIRING_PROMPT_COOLDOWN_MS;
  assert.equal(await showUnreachablePopup(deps, A, FRONT_TAB), true);
  assert.equal(opened.length, 3);
});

test('a connect from a background tab, or from no tab, opens nothing and spends no turn of its origin', async () => {
  const { deps, opened, pings } = world();
  assert.equal(await showUnreachablePopup(deps, A, BACK_TAB), false);
  assert.equal(await showUnreachablePopup(deps, A, undefined), false);
  const gone = world({
    activeWindowOf: () => Promise.reject(new Error('no tab with id 7')),
  });
  assert.equal(await showUnreachablePopup(gone.deps, A, FRONT_TAB), false);
  assert.deepEqual(opened, []);
  assert.equal(pings.n, 0);
  // The same origin brought to the front still gets its popup.
  assert.equal(await showUnreachablePopup(deps, A, FRONT_TAB), true);
  assert.deepEqual(opened, [WINDOW]);
});
