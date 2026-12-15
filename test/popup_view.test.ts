import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveHolderBanner,
  deriveStatusView,
  deriveVersionBanner,
  isThemeChoice,
  nextTheme,
  parseManualPort,
  resolveTheme,
  themeToggleLabel,
  truncateIid,
} from '../src/popup/popup_view';
import { WEB3_PROTOCOL_VERSION, formatVersion } from '../src/protocol/envelope';

test('deriveStatusView maps the three connection states', () => {
  // offline — connected:false dominates regardless of status.
  const off = deriveStatusView({ connected: false, iid: 'x', port: 8114 });
  assert.equal(off.state, 'offline');
  assert.equal(off.action?.kind, 'retry');
  assert.equal(off.portWarn, true); // a wrong port is a common offline cause

  // unlocked — ready to sign, no action offered.
  const up = deriveStatusView({
    connected: true,
    status: 'unlocked',
    iid: 'x',
    port: 8114,
  });
  assert.equal(up.state, 'unlocked');
  assert.equal(up.action, null);
  assert.equal(up.portWarn, false);
  assert.match(up.label, /ready/i);

  // locked — connected but locked, Retry offered.
  const lk = deriveStatusView({
    connected: true,
    status: 'locked',
    iid: 'x',
    port: 8114,
  });
  assert.equal(lk.state, 'locked');
  assert.equal(lk.action?.kind, 'retry');
  assert.equal(lk.portWarn, false);
});

test('deriveStatusView treats connected-but-unknown-status as locked (conservative)', () => {
  const v = deriveStatusView({ connected: true, iid: 'x', port: 8114 });
  assert.equal(v.state, 'locked'); // never claim "ready to sign" without confirmation
});

test('truncateIid shows first 4 / last 4 of a UUID, leaves short strings as-is', () => {
  assert.equal(
    truncateIid('8f3a1b2c-0000-0000-0000-0000000ac1d2'),
    '8f3a…c1d2'
  );
  assert.equal(truncateIid(''), '');
  assert.equal(truncateIid('short'), 'short'); // <= 9 chars → verbatim
});

test('resolveTheme: auto follows the OS, explicit choices win', () => {
  assert.equal(resolveTheme('auto', true), 'dark');
  assert.equal(resolveTheme('auto', false), 'light');
  assert.equal(resolveTheme('light', true), 'light'); // manual light beats a dark OS
  assert.equal(resolveTheme('dark', false), 'dark'); // manual dark beats a light OS
});

test('nextTheme cycles auto → light → dark → auto', () => {
  assert.equal(nextTheme('auto'), 'light');
  assert.equal(nextTheme('light'), 'dark');
  assert.equal(nextTheme('dark'), 'auto');
});

test('isThemeChoice validates the persisted value', () => {
  assert.equal(isThemeChoice('auto'), true);
  assert.equal(isThemeChoice('light'), true);
  assert.equal(isThemeChoice('dark'), true);
  assert.equal(isThemeChoice('neon'), false);
  assert.equal(isThemeChoice(undefined), false);
  assert.equal(isThemeChoice(42), false);
});

test('themeToggleLabel describes the CURRENT choice', () => {
  assert.match(themeToggleLabel('auto').label, /system/i);
  assert.match(themeToggleLabel('light').label, /light/i);
  assert.match(themeToggleLabel('dark').label, /dark/i);
  // each has a non-empty glyph
  for (const c of ['auto', 'light', 'dark'] as const) {
    assert.ok(themeToggleLabel(c).glyph.length > 0);
  }
});

test('parseManualPort accepts unprivileged ports, trims, rejects the rest', () => {
  assert.equal(parseManualPort('8114'), 8114);
  assert.equal(parseManualPort('  9000  '), 9000); // trimmed
  assert.equal(parseManualPort('65535'), 65535);
  assert.equal(parseManualPort('1025'), 1025);
  // Privileged / out-of-range / non-numeric / empty → null.
  assert.equal(parseManualPort('1024'), null);
  assert.equal(parseManualPort('80'), null);
  assert.equal(parseManualPort('65536'), null);
  assert.equal(parseManualPort('0'), null);
  assert.equal(parseManualPort(''), null);
  assert.equal(parseManualPort('80a'), null);
  assert.equal(parseManualPort('8.1'), null);
  assert.equal(parseManualPort('-8114'), null);
});

test('deriveVersionBanner: null when compatible/unknown, prompt per side', () => {
  const base = { connected: true, iid: 'x', port: 8114 };
  // Peer versions are derived from our own so the banner logic holds across a
  // protocol bump: a newer/older desktop is one major above/below ours.
  const ours = WEB3_PROTOCOL_VERSION;
  const desktopNewer = { ...ours, major: ours.major + 1 };
  const desktopOlder = { ...ours, major: ours.major - 1 };
  // No verdict yet → nothing to show.
  assert.equal(deriveVersionBanner(base), null);
  // Compatible → nothing to show.
  assert.equal(
    deriveVersionBanner({
      ...base,
      version: { compatible: true, desktop: { ...ours, minor: 0 } },
    }),
    null
  );
  // Extension behind → "update the extension", with both versions in the detail.
  const ext = deriveVersionBanner({
    ...base,
    version: {
      compatible: false,
      updateSide: 'extension',
      desktop: desktopNewer,
    },
  });
  assert.ok(ext !== null);
  assert.match(ext.label, /update the extension/i);
  assert.ok(ext.detail.includes(formatVersion(desktopNewer)));
  assert.ok(ext.detail.includes(formatVersion(ours)));
  // Extension ahead → "update the desktop app".
  const desk = deriveVersionBanner({
    ...base,
    version: {
      compatible: false,
      updateSide: 'desktop',
      desktop: desktopOlder,
    },
  });
  assert.ok(desk !== null);
  assert.match(desk.label, /update the desktop/i);
});

const ALL_OURS = {
  ethereum: 'airnox',
  tronWeb: 'airnox',
  tronLink: 'airnox',
  tron: 'airnox',
  airnox: 'airnox',
} as const;

test('no holder notice without an answer, or when AirNox or nobody holds the globals', () => {
  assert.equal(deriveHolderBanner(undefined), null);
  assert.equal(deriveHolderBanner({}), null);
  assert.equal(deriveHolderBanner({ holders: ALL_OURS }), null);
  assert.equal(
    deriveHolderBanner({
      holders: { ...ALL_OURS, ethereum: 'none', tron: 'none' },
    }),
    null
  );
});

test('another wallet holding window.ethereum is named as an Ethereum takeover', () => {
  const b = deriveHolderBanner({ holders: { ...ALL_OURS, ethereum: 'other' } });
  assert.ok(b);
  assert.equal(b.label, 'Another web3 wallet controls this page');
  assert.equal(
    b.detail,
    'Ethereum dApps on this tab reach that wallet, not AirNox. A dApp that offers a list of wallets can still connect to AirNox.'
  );
});

test('any TRON global held by another wallet is one TRON takeover, with no list hint', () => {
  for (const key of ['tronWeb', 'tronLink', 'tron'] as const) {
    const b = deriveHolderBanner({ holders: { ...ALL_OURS, [key]: 'other' } });
    assert.ok(b, key);
    assert.equal(
      b.detail,
      'TRON dApps on this tab reach that wallet, not AirNox.',
      key
    );
  }
});

test('the holder notice names every ecosystem taken, in a fixed order', () => {
  const two = deriveHolderBanner({
    holders: {
      ...ALL_OURS,
      ethereum: 'other',
      tronWeb: 'other',
      tron: 'other',
    },
  });
  assert.equal(
    two?.detail,
    'Ethereum and TRON dApps on this tab reach that wallet, not AirNox. A dApp that offers a list of wallets can still connect to AirNox.'
  );
  const three = deriveHolderBanner({
    holders: {
      ...ALL_OURS,
      airnox: 'other',
      tronLink: 'other',
      ethereum: 'other',
    },
  });
  assert.equal(
    three?.detail,
    'Ethereum, TRON and TON dApps on this tab reach that wallet, not AirNox. A dApp that offers a list of wallets can still connect to AirNox.'
  );
  const ton = deriveHolderBanner({ holders: { ...ALL_OURS, airnox: 'other' } });
  assert.equal(
    ton?.detail,
    'TON dApps on this tab reach that wallet, not AirNox.'
  );
});

test('an unreachable desktop is a card: what is wrong, what to do, and Try again to re-probe', () => {
  for (const notPaired of [undefined, false, true]) {
    const off = deriveStatusView({
      connected: false,
      iid: 'x',
      port: null,
      notPaired,
    });
    assert.equal(off.state, 'offline');
    assert.equal(off.card, true);
    assert.equal(off.label, 'AirNox Wallet is not connected');
    assert.equal(
      off.sublabel,
      'Start AirNox Wallet on this computer, then try again.'
    );
    assert.deepEqual(off.action, { kind: 'retry', label: 'Try again' });
  }
});

test('a reachable desktop that holds no pairing for this browser is a card whose action pairs', () => {
  for (const status of ['unlocked', 'locked', undefined] as const) {
    const v = deriveStatusView({
      connected: true,
      status,
      iid: 'x',
      port: 8114,
      notPaired: true,
    });
    assert.equal(v.state, 'unpaired');
    assert.equal(v.card, true);
    assert.equal(v.label, 'This browser is not paired');
    assert.match(v.sublabel, /code/);
    assert.deepEqual(v.action, { kind: 'pair', label: 'Pair' });
    assert.equal(v.portWarn, false);
  }
});

test('the ready and locked states stay the compact status bar', () => {
  const up = deriveStatusView({
    connected: true,
    status: 'unlocked',
    iid: 'x',
    port: 8114,
    notPaired: false,
  });
  assert.equal(up.card, false);
  const lk = deriveStatusView({
    connected: true,
    status: 'locked',
    iid: 'x',
    port: 8114,
  });
  assert.equal(lk.card, false);
  assert.deepEqual(lk.action, { kind: 'retry', label: 'Retry' });
});

test('a desktop that refuses the pairing this browser keeps is not told apart as unpaired: the card says it does not recognise the browser, and pairs again', () => {
  const kept = deriveStatusView(
    {
      connected: true,
      status: 'unlocked',
      iid: 'x',
      port: 8114,
      notPaired: true,
    },
    true
  );
  assert.equal(kept.state, 'unpaired');
  assert.equal(kept.card, true);
  assert.equal(kept.label, 'AirNox Wallet does not recognise this browser');
  assert.equal(
    kept.sublabel,
    'If another profile is open, open the one you paired this browser with; otherwise pair again.'
  );
  assert.deepEqual(kept.action, { kind: 'pair', label: 'Pair again' });

  // No key here, or none known: the browser is simply not paired.
  for (const paired of [false, undefined]) {
    const none = deriveStatusView(
      {
        connected: true,
        status: 'locked',
        iid: 'x',
        port: 8114,
        notPaired: true,
      },
      paired
    );
    assert.equal(none.label, 'This browser is not paired');
    assert.deepEqual(none.action, { kind: 'pair', label: 'Pair' });
  }
});

test('a desktop that answered but could not confirm this browser is not told to be started', () => {
  for (const paired of [true, false, undefined]) {
    const v = deriveStatusView(
      { connected: false, iid: 'x', port: null, handshakeFailed: true },
      paired
    );
    assert.equal(v.state, 'offline');
    assert.equal(v.card, true);
    assert.equal(v.label, 'AirNox Wallet could not confirm this browser');
    assert.equal(
      v.sublabel,
      'Open the profile you paired this browser with, then try again, or pair again.'
    );
    assert.doesNotMatch(v.sublabel, /Start/);
    assert.deepEqual(v.action, { kind: 'retry', label: 'Try again' });
    assert.equal(v.portWarn, false);
  }
  const off = deriveStatusView({
    connected: false,
    iid: 'x',
    port: null,
    handshakeFailed: false,
  });
  assert.equal(off.label, 'AirNox Wallet is not connected');
});

test('the not-connected card offers the download: a button until this browser has paired, then a link', () => {
  const offline = { connected: false, iid: 'x', port: null };
  const offer = (paired?: boolean, pairedOnce?: boolean): unknown =>
    deriveStatusView(offline, paired, pairedOnce).download;
  assert.equal(offer(false, false), 'button');
  assert.equal(offer(undefined, false), 'button');
  assert.equal(offer(), 'button');
  // A key held now, or a pairing made once whose key is gone or unreadable.
  assert.equal(offer(true, false), 'link');
  assert.equal(offer(true, true), 'link');
  assert.equal(offer(false, true), 'link');
  assert.equal(offer(undefined, true), 'link');
});

test('no card offers the download once a desktop app has answered', () => {
  const on = { connected: true, iid: 'x', port: 8114 };
  const replies = [
    { connected: false, iid: 'x', port: null, handshakeFailed: true },
    { ...on, notPaired: true },
    { ...on, status: 'unlocked' as const },
    { ...on, status: 'locked' as const },
    {
      ...on,
      notice: { kind: 'connect' as const, origin: 'https://app.example' },
    },
  ];
  for (const reply of replies) {
    for (const paired of [true, false]) {
      assert.equal(
        deriveStatusView(reply, paired, paired).download,
        null,
        JSON.stringify(reply)
      );
    }
  }
});

// ── the switch-to-the-wallet card ─────────────────────────────────────────────

const LONG_ORIGIN =
  'https://a-very-long-subdomain-name-that-a-site-might-choose.app.example.com:8443';

test('a site’s connect the desktop is asking about is the switch card: pick a wallet, the origin whole', () => {
  for (const status of ['unlocked', 'locked', undefined] as const) {
    const v = deriveStatusView({
      connected: true,
      status,
      iid: 'x',
      port: 8114,
      notice: { kind: 'connect', origin: LONG_ORIGIN },
    });
    assert.equal(v.state, 'notice');
    assert.equal(v.card, true);
    assert.equal(v.label, 'Switch to AirNox Wallet');
    assert.equal(
      v.sublabel,
      `Choose the wallet to connect to ${LONG_ORIGIN} in AirNox Wallet.`
    );
    assert.equal(v.action, null);
    assert.equal(v.portWarn, false);
  }
});

test('a sign request is the switch card: review and approve, the origin whole', () => {
  const v = deriveStatusView({
    connected: true,
    status: 'unlocked',
    iid: 'x',
    port: 8114,
    notice: { kind: 'sign', origin: LONG_ORIGIN },
  });
  assert.equal(v.label, 'Switch to AirNox Wallet');
  assert.equal(
    v.sublabel,
    `Review and approve the request from ${LONG_ORIGIN} in AirNox Wallet.`
  );
  assert.ok(v.sublabel.includes(LONG_ORIGIN));
  assert.equal(v.action, null);
});

test('an add-chain or a watch-asset is the switch card: review the request, the origin whole', () => {
  for (const status of ['unlocked', 'locked', undefined] as const) {
    const v = deriveStatusView(
      {
        connected: true,
        status,
        iid: 'x',
        port: 8114,
        notice: { kind: 'review', origin: LONG_ORIGIN },
      },
      true
    );
    assert.equal(v.state, 'notice');
    assert.equal(v.card, true);
    assert.equal(v.label, 'Switch to AirNox Wallet');
    assert.equal(
      v.sublabel,
      `Review the request from ${LONG_ORIGIN} in AirNox Wallet.`
    );
    assert.equal(v.action, null);
    assert.equal(v.portWarn, false);
  }
});

test('the not-connected, could-not-confirm and not-paired cards win over a review notice too', () => {
  const notice = { kind: 'review', origin: 'https://a.app' } as const;
  const off = deriveStatusView({
    connected: false,
    iid: 'x',
    port: null,
    notice,
  });
  assert.equal(off.label, 'AirNox Wallet is not connected');
  const failed = deriveStatusView({
    connected: false,
    iid: 'x',
    port: null,
    handshakeFailed: true,
    notice,
  });
  assert.equal(failed.label, 'AirNox Wallet could not confirm this browser');
  const unpaired = deriveStatusView({
    connected: true,
    status: 'unlocked',
    iid: 'x',
    port: 8114,
    notPaired: true,
    notice,
  });
  assert.equal(unpaired.label, 'This browser is not paired');
  const lost = deriveStatusView(
    {
      connected: true,
      status: 'unlocked',
      iid: 'x',
      port: 8114,
      notPaired: true,
      notice,
    },
    true
  );
  assert.equal(lost.label, 'AirNox Wallet does not recognise this browser');
});

test('the not-connected, could-not-confirm and not-paired cards win over a notice', () => {
  const notice = { kind: 'sign', origin: 'https://a.app' } as const;
  const off = deriveStatusView({
    connected: false,
    iid: 'x',
    port: null,
    notice,
  });
  assert.equal(off.label, 'AirNox Wallet is not connected');
  const failed = deriveStatusView({
    connected: false,
    iid: 'x',
    port: null,
    handshakeFailed: true,
    notice,
  });
  assert.equal(failed.label, 'AirNox Wallet could not confirm this browser');
  const unpaired = deriveStatusView({
    connected: true,
    status: 'unlocked',
    iid: 'x',
    port: 8114,
    notPaired: true,
    notice,
  });
  assert.equal(unpaired.label, 'This browser is not paired');
});
