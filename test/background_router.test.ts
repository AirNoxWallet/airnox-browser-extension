import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  BackgroundRouter,
  RouterDeps,
  walletRequestKind,
} from '../src/background/background_router';
import { OutboundFrame, PortPoster } from '../src/background/post_to_port';
import { SenderLike } from '../src/background/sender_policy';
import {
  PortEvent,
  PortHello,
  PortRequest,
  PortResult,
} from '../src/protocol/bridge';
import {
  ErrorCode,
  Event,
  Request,
  Response,
  VersionVerdict,
  WEB3_PROTOCOL_VERSION,
} from '../src/protocol/envelope';

// A stub content port: records the frames the router posts to it, and works as a
// Map key (object identity).
class StubPort implements PortPoster {
  readonly sent: OutboundFrame[] = [];
  postMessage(frame: OutboundFrame): void {
    this.sent.push(frame);
  }
}

// What the browser reports for a content script in a tab's top frame (Chrome
// shape: it names the origin itself).
function topFrameSender(origin: string): SenderLike {
  return { tab: { id: 7 }, frameId: 0, url: `${origin}/dapp`, origin };
}

// Open a port as the browser would for a page of `origin`, then say its hello,
// as the content script does first thing on every port.
function bindPort(
  router: BackgroundRouter,
  port: StubPort,
  origin: string
): void {
  assert.equal(router.openPort(port, topFrameSender(origin)), true);
  assert.equal(router.handleHello(port, { kind: 'hello', origin }), true);
}

function boundPort(
  router: BackgroundRouter,
  origin: string = RPC.origin
): StubPort {
  const port = new StubPort();
  bindPort(router, port, origin);
  return port;
}

const asResult = (f: OutboundFrame): PortResult => f as PortResult;
const asEvent = (f: OutboundFrame): PortEvent => f as PortEvent;

function okResponse(result: unknown): Response {
  return { v: WEB3_PROTOCOL_VERSION, iid: 'iid', rid: 'rid', ok: true, result };
}

// Build router deps; the default `send` records the wire frames it receives.
function makeDeps(overrides: Partial<RouterDeps> = {}): {
  deps: RouterDeps;
  sent: Request[];
} {
  const sent: Request[] = [];
  const deps: RouterDeps = {
    send: (wire) => {
      sent.push(wire);
      return Promise.resolve(okResponse('OK'));
    },
    iid: () => Promise.resolve('the-iid'),
    newRid: () => 'the-rid',
    ...overrides,
  };
  return { deps, sent };
}

const RPC: PortRequest = {
  kind: 'rpc',
  id: 'req-1',
  ns: 'evm',
  origin: 'https://app.example',
  method: 'eth_requestAccounts',
  params: [],
};

const INCOMPATIBLE: VersionVerdict = {
  compatible: false,
  updateSide: 'extension',
  desktop: { wallet: 2, major: 99, minor: 0 },
};

function pushEvent(origin: string): Event {
  return {
    v: WEB3_PROTOCOL_VERSION,
    iid: 'iid',
    ns: 'evm',
    origin,
    event: 'accountsChanged',
    data: ['0x1'],
  };
}

test('routeEvent delivers a push only to ports serving the target origin', () => {
  const { deps } = makeDeps();
  const router = new BackgroundRouter(deps);
  const a = new StubPort();
  const b = new StubPort();
  bindPort(router, a, 'https://a.example');
  bindPort(router, b, 'https://b.example');

  router.routeEvent(pushEvent('https://a.example'));

  assert.equal(a.sent.length, 1);
  assert.equal(asEvent(a.sent[0]).kind, 'event');
  assert.equal(asEvent(a.sent[0]).event, 'accountsChanged');
  assert.equal(b.sent.length, 0); // another origin never sees it
});

test('routeEvent drops an origin-less event', () => {
  const { deps } = makeDeps();
  const router = new BackgroundRouter(deps);
  const a = new StubPort();
  bindPort(router, a, 'https://a.example');
  router.routeEvent(pushEvent(''));
  assert.equal(a.sent.length, 0);
});

test('dropPort stops further pushes to that port', () => {
  const { deps } = makeDeps();
  const router = new BackgroundRouter(deps);
  const a = new StubPort();
  bindPort(router, a, 'https://a.example');
  router.dropPort(a);
  router.routeEvent(pushEvent('https://a.example'));
  assert.equal(a.sent.length, 0);
});

test('handleRpc fails fast on an incompatible version, without a round-trip', async () => {
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  router.setVerdict(INCOMPATIBLE);
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(sent.length, 0); // never reached the desktop
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).ok, false);
  assert.equal(
    asResult(port.sent[0]).error?.code,
    ErrorCode.VersionIncompatible
  );
});

test('handleRpc refuses a non-dApp namespace, without a round-trip', async () => {
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);

  await router.handleRpc(port, { ...RPC, ns: 'sys', method: 'sys_ping' });

  assert.equal(sent.length, 0);
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.MalformedRequest);
});

test('handleRpc builds the wire frame and forwards the desktop result', async () => {
  const captured: Request[] = [];
  const router = new BackgroundRouter({
    send: (wire) => {
      captured.push(wire);
      return Promise.resolve(okResponse(['0xabc']));
    },
    iid: () => Promise.resolve('the-iid'),
    newRid: () => 'the-rid',
  });
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(captured.length, 1);
  assert.equal(captured[0].iid, 'the-iid');
  assert.equal(captured[0].rid, 'the-rid');
  assert.equal(captured[0].ns, 'evm');
  assert.equal(captured[0].origin, 'https://app.example');
  assert.equal(captured[0].method, 'eth_requestAccounts');
  assert.equal(asResult(port.sent[0]).ok, true);
  assert.deepEqual(asResult(port.sent[0]).result, ['0xabc']);
});

test('handleRpc maps a transport rejection to a Disconnected reply', async () => {
  const { deps } = makeDeps({
    send: () => Promise.reject(new Error('boom')),
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).ok, false);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.Disconnected);
  assert.equal(asResult(port.sent[0]).error?.message, 'boom');
});

test('handleRpc forwards a desktop application error verbatim (not Disconnected)', async () => {
  // A desktop-returned error (ok:false, e.g. the user rejected) is NOT a
  // transport failure — it must reach the dApp with its own code, not be
  // rewritten as Disconnected.
  const appError = { code: ErrorCode.UserRejected, message: 'user rejected' };
  const router = new BackgroundRouter({
    send: () =>
      Promise.resolve({
        v: WEB3_PROTOCOL_VERSION,
        iid: 'iid',
        rid: 'rid',
        ok: false,
        error: appError,
      }),
    iid: () => Promise.resolve('the-iid'),
    newRid: () => 'the-rid',
  });
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).ok, false);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.UserRejected);
  assert.equal(asResult(port.sent[0]).error?.message, 'user rejected');
});

test('handleRpc maps a non-Error throw to a generic transport error', async () => {
  const nonError: unknown = 'a bare string, not an Error';
  const router = new BackgroundRouter({
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the non-Error is the case under test
    send: () => Promise.reject(nonError),
    iid: () => Promise.resolve('the-iid'),
    newRid: () => 'the-rid',
  });
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.Disconnected);
  assert.equal(asResult(port.sent[0]).error?.message, 'transport error');
});

test('handleRpc answers a desktop 4100 to the requesting port only, never as a push', async () => {
  // A page's providers forget their cached accounts when their own request comes
  // back Unauthorized (the desktop no longer grants that origin). The refusal is
  // a REPLY, correlated by the request id — it must not reach another origin's
  // page, nor another tab of the same origin, which learns from its own requests.
  const router = new BackgroundRouter({
    send: () =>
      Promise.resolve({
        v: WEB3_PROTOCOL_VERSION,
        iid: 'iid',
        rid: 'rid',
        ok: false,
        error: {
          code: ErrorCode.Unauthorized,
          message: 'origin is not connected for this chain',
        },
      }),
    iid: () => Promise.resolve('the-iid'),
    newRid: () => 'the-rid',
  });
  const requester = new StubPort();
  const otherOrigin = new StubPort();
  const sameOriginOtherTab = new StubPort();
  bindPort(router, requester, RPC.origin);
  bindPort(router, otherOrigin, 'https://other.example');
  bindPort(router, sameOriginOtherTab, RPC.origin);

  await router.handleRpc(requester, RPC);

  assert.equal(requester.sent.length, 1);
  assert.equal(asResult(requester.sent[0]).kind, 'rpc-result');
  assert.equal(asResult(requester.sent[0]).id, RPC.id);
  assert.equal(asResult(requester.sent[0]).error?.code, ErrorCode.Unauthorized);
  assert.equal(otherOrigin.sent.length, 0);
  assert.equal(sameOriginOtherTab.sent.length, 0);
});

// ── the SW re-checks what the content script relays ──────────────────────────
// The content script refuses these already; the SW refuses them again, so a
// frame the desktop cannot parse never reaches the socket whichever path brought
// it in.

test('handleRpc refuses a non-string chain or a bad method, without a round-trip', async () => {
  const bad: Array<Record<string, unknown>> = [
    { chain: 1 },
    { chain: null },
    { method: '' },
    { method: 7 },
    { method: 'm'.repeat(129) },
    { id: 'i'.repeat(129) },
  ];
  for (const fields of bad) {
    const { deps, sent } = makeDeps();
    const router = new BackgroundRouter(deps);
    const port = boundPort(router);

    await router.handleRpc(port, { ...RPC, ...fields });

    assert.equal(sent.length, 0, JSON.stringify(fields));
    assert.equal(port.sent.length, 1);
    assert.equal(asResult(port.sent[0]).ok, false);
    assert.equal(asResult(port.sent[0]).id, fields.id ?? RPC.id);
    assert.equal(
      asResult(port.sent[0]).error?.code,
      ErrorCode.MalformedRequest
    );
  }
});

test('handleRpc drops a frame with no string id: nothing to answer, nothing sent', async () => {
  for (const id of [undefined, 1, null]) {
    const { deps, sent } = makeDeps();
    const router = new BackgroundRouter(deps);
    const port = boundPort(router);

    await router.handleRpc(port, { ...RPC, id } as unknown as PortRequest);

    assert.equal(sent.length, 0);
    assert.equal(port.sent.length, 0);
  }
});

// ── the origin comes from the browser, not from the frame ────────────────────
// A renderer compromised on one site can write any origin into the frames its
// content script sends. The port's origin is the one the browser attests for its
// sender; the hello and every request must name it, or they are refused.

test('openPort refuses a sender that is not a content script in a top frame', () => {
  const senders: Array<SenderLike | undefined> = [
    undefined,
    { frameId: 0, url: 'https://a.example/', origin: 'https://a.example' },
    {
      tab: { id: 7 },
      frameId: 3,
      url: 'https://a.example/',
      origin: 'https://a.example',
    },
    { tab: { id: 7 }, url: 'https://a.example/', origin: 'https://a.example' },
    { tab: { id: 7 }, frameId: 0 },
  ];
  for (const sender of senders) {
    const { deps } = makeDeps();
    const router = new BackgroundRouter(deps);
    const port = new StubPort();
    assert.equal(router.openPort(port, sender), false, JSON.stringify(sender));
    // Nothing it says afterwards binds it.
    assert.equal(
      router.handleHello(port, { kind: 'hello', origin: 'https://a.example' }),
      false
    );
    router.routeEvent(pushEvent('https://a.example'));
    assert.equal(port.sent.length, 0);
  }
});

test('a hello naming another origin than the sender is refused and binds nothing', async () => {
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = new StubPort();
  assert.equal(
    router.openPort(port, topFrameSender('https://evil.example')),
    true
  );

  assert.equal(
    router.handleHello(port, { kind: 'hello', origin: 'https://bank.example' }),
    false
  );

  // Neither origin's push reaches it.
  router.routeEvent(pushEvent('https://bank.example'));
  router.routeEvent(pushEvent('https://evil.example'));
  assert.equal(port.sent.length, 0);
  // Nor does a request on it reach the desktop.
  await router.handleRpc(port, { ...RPC, origin: 'https://bank.example' });
  assert.equal(sent.length, 0);
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).id, RPC.id);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.MalformedRequest);
});

test('a hello that is not an object with a string origin is refused', () => {
  for (const hello of [{ kind: 'hello' }, { kind: 'hello', origin: 7 }, null]) {
    const { deps } = makeDeps();
    const router = new BackgroundRouter(deps);
    const port = new StubPort();
    router.openPort(port, topFrameSender('https://a.example'));
    assert.equal(
      router.handleHello(port, hello as unknown as PortHello),
      false,
      JSON.stringify(hello)
    );
  }
});

test('a request on a port that has not said hello is refused without a round-trip', async () => {
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = new StubPort();
  router.openPort(port, topFrameSender(RPC.origin));

  await router.handleRpc(port, RPC);

  assert.equal(sent.length, 0);
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).ok, false);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.MalformedRequest);
});

test('a request naming another origin than its port is refused without a round-trip', async () => {
  // The bound page is evil.example; its renderer writes a granted origin into
  // the request to act as that site.
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = boundPort(router, 'https://evil.example');

  await router.handleRpc(port, { ...RPC, origin: 'https://bank.example' });

  assert.equal(sent.length, 0);
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).id, RPC.id);
  assert.equal(asResult(port.sent[0]).ok, false);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.MalformedRequest);
});

test('a port whose sender has only a URL (Firefox) is bound to that URL origin', async () => {
  const { deps, sent } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = new StubPort();
  assert.equal(
    router.openPort(port, {
      tab: { id: 2 },
      frameId: 0,
      url: 'https://app.example:443/swap?x=1#y',
    }),
    true
  );
  assert.equal(
    router.handleHello(port, { kind: 'hello', origin: 'https://app.example' }),
    true
  );

  await router.handleRpc(port, RPC);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].origin, 'https://app.example');
});

test('dropPort forgets the attested origin too: a later hello binds nothing', () => {
  const { deps } = makeDeps();
  const router = new BackgroundRouter(deps);
  const port = new StubPort();
  router.openPort(port, topFrameSender('https://a.example'));
  router.dropPort(port);
  assert.equal(
    router.handleHello(port, { kind: 'hello', origin: 'https://a.example' }),
    false
  );
});

// ── the state popup on a connect that found no desktop ──────────────────────

const connectOf = (ns: PortRequest['ns'], method: string): PortRequest => ({
  ...RPC,
  ns,
  method,
});

function disconnected(): Response {
  return {
    v: WEB3_PROTOCOL_VERSION,
    iid: 'iid',
    rid: 'rid',
    ok: false,
    error: { code: ErrorCode.Disconnected, message: 'no desktop' },
  };
}

test('a connect the desktop could not be reached for asks for the state popup once, and the dApp still hears 4900', async () => {
  let asked = 0;
  const { deps } = makeDeps({
    send: () => Promise.reject(new Error('cannot reach the desktop')),
    desktopUnreachable: () => {
      asked++;
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);

  await router.handleRpc(port, RPC);

  assert.equal(asked, 1);
  assert.equal(port.sent.length, 1);
  assert.equal(asResult(port.sent[0]).error?.code, ErrorCode.Disconnected);
  assert.equal(
    asResult(port.sent[0]).error?.message,
    'cannot reach the desktop'
  );
});

test('every provider’s connect answered 4900 (a failed handshake) asks for the popup, once per attempt', async () => {
  let asked = 0;
  const { deps } = makeDeps({
    send: () => Promise.resolve(disconnected()),
    desktopUnreachable: () => {
      asked++;
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  const connects: Array<[PortRequest['ns'], string]> = [
    ['evm', 'eth_requestAccounts'],
    ['evm', 'wallet_requestPermissions'],
    ['wstd', 'standard:connect'],
    ['tonconnect', 'tonConnect_connect'],
    ['tron', 'tron_requestAccounts'],
  ];
  for (const [ns, method] of connects) {
    await router.handleRpc(port, connectOf(ns, method));
  }
  assert.equal(asked, connects.length);
  // A second attempt of the same connect asks again: one per attempt.
  await router.handleRpc(port, RPC);
  assert.equal(asked, connects.length + 1);
});

test('a passive call, a chain switch, or a connect refused for another reason asks for no popup', async () => {
  let asked = 0;
  const desktopUnreachable = () => {
    asked++;
  };
  const failing = new BackgroundRouter(
    makeDeps({
      send: () => Promise.reject(new Error('cannot reach the desktop')),
      desktopUnreachable,
    }).deps
  );
  const port = boundPort(failing);
  for (const method of [
    'eth_accounts',
    'eth_chainId',
    'net_version',
    'wallet_switchEthereumChain',
    'personal_sign',
  ]) {
    await failing.handleRpc(port, connectOf('evm', method));
  }
  await failing.handleRpc(port, connectOf('wstd', 'standard:disconnect'));
  await failing.handleRpc(
    port,
    connectOf('tonconnect', 'tonConnect_restoreConnection')
  );

  for (const code of [
    ErrorCode.NotPaired,
    ErrorCode.UserRejected,
    ErrorCode.WalletLocked,
    ErrorCode.Unauthorized,
  ]) {
    const refusing = new BackgroundRouter(
      makeDeps({
        send: () =>
          Promise.resolve({
            v: WEB3_PROTOCOL_VERSION,
            iid: 'iid',
            rid: 'rid',
            ok: false,
            error: { code, message: 'refused' },
          }),
        desktopUnreachable,
      }).deps
    );
    await refusing.handleRpc(boundPort(refusing), RPC);
  }

  // The version fail-fast answers without a round trip: the desktop was reached.
  const stale = new BackgroundRouter(makeDeps({ desktopUnreachable }).deps);
  stale.setVerdict(INCOMPATIBLE);
  await stale.handleRpc(boundPort(stale), RPC);

  assert.equal(asked, 0);
});

test('the popup is asked for the origin the port is bound to and the tab its sender is in', async () => {
  const asked: Array<[string, number | undefined]> = [];
  const { deps } = makeDeps({
    send: () => Promise.reject(new Error('cannot reach the desktop')),
    desktopUnreachable: (origin, tabId) => {
      asked.push([origin, tabId]);
    },
  });
  const router = new BackgroundRouter(deps);
  await router.handleRpc(boundPort(router), RPC);
  // A sender whose tab carries no id (none the browser would give) names none.
  const noId = new StubPort();
  assert.equal(
    router.openPort(noId, {
      tab: {},
      frameId: 0,
      url: 'https://other.example/x',
      origin: 'https://other.example',
    }),
    true
  );
  assert.equal(
    router.handleHello(noId, {
      kind: 'hello',
      origin: 'https://other.example',
    }),
    true
  );
  await router.handleRpc(noId, { ...RPC, origin: 'https://other.example' });
  assert.deepEqual(asked, [
    [RPC.origin, 7],
    ['https://other.example', undefined],
  ]);
});

// ── the switch-to-the-wallet popup on a request the desktop asks about ──────

const SIGNS: Array<[PortRequest['ns'], string]> = [
  ['evm', 'personal_sign'],
  ['evm', 'eth_signTypedData_v4'],
  ['evm', 'eth_sendTransaction'],
  ['wstd', 'solana:signMessage'],
  ['wstd', 'solana:signTransaction'],
  ['wstd', 'solana:signAndSendTransaction'],
  ['wstd', 'sui:signPersonalMessage'],
  ['wstd', 'sui:signTransaction'],
  ['wstd', 'sui:signAndExecuteTransaction'],
  ['tonconnect', 'tonConnect_sendTransaction'],
  ['tonconnect', 'tonConnect_signData'],
  ['tron', 'tron_signMessageV2'],
  ['tron', 'tron_signTransaction'],
];

const CONNECTS: Array<[PortRequest['ns'], string]> = [
  ['evm', 'eth_requestAccounts'],
  ['evm', 'wallet_requestPermissions'],
  ['wstd', 'standard:connect'],
  ['tonconnect', 'tonConnect_connect'],
  ['tron', 'tron_requestAccounts'],
];

// A chain switch asks the person to pick a wallet, as a connect does (the
// desktop asks unless the site is already connected on that chain); an
// add-chain and a watch-asset ask for a review.
const SWITCHES: Array<[PortRequest['ns'], string]> = [
  ['evm', 'wallet_switchEthereumChain'],
];

const REVIEWS: Array<[PortRequest['ns'], string]> = [
  ['evm', 'wallet_addEthereumChain'],
  ['evm', 'wallet_watchAsset'],
];

test('every connect, switch, sign and review request tells the worker once, before it is sent, with its kind, origin and tab', async () => {
  const told: Array<[string, number | undefined, string]> = [];
  let sentBeforeTold = 0;
  const { deps, sent } = makeDeps({
    walletRequest: (origin, tabId, kind) => {
      told.push([origin, tabId, kind]);
      sentBeforeTold += sent.length - (told.length - 1);
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  for (const [ns, method] of CONNECTS) {
    await router.handleRpc(port, connectOf(ns, method));
  }
  for (const [ns, method] of [...SWITCHES, ...SIGNS, ...REVIEWS]) {
    await router.handleRpc(port, connectOf(ns, method));
  }
  assert.equal(sentBeforeTold, 0);
  assert.equal(
    sent.length,
    CONNECTS.length + SWITCHES.length + SIGNS.length + REVIEWS.length
  );
  assert.deepEqual(told, [
    ...CONNECTS.map(() => [RPC.origin, 7, 'connect']),
    ...SWITCHES.map(() => [RPC.origin, 7, 'connect']),
    ...SIGNS.map(() => [RPC.origin, 7, 'sign']),
    ...REVIEWS.map(() => [RPC.origin, 7, 'review']),
  ]);
});

test('walletRequestKind names the connects, the switch, the signs and the reviews, and nothing else', () => {
  for (const [, method] of [...CONNECTS, ...SWITCHES]) {
    assert.equal(walletRequestKind(method), 'connect');
  }
  for (const [, method] of SIGNS) {
    assert.equal(walletRequestKind(method), 'sign');
  }
  for (const [, method] of REVIEWS) {
    assert.equal(walletRequestKind(method), 'review');
  }
  for (const method of [
    'eth_accounts',
    'eth_chainId',
    'net_version',
    'tonConnect_restoreConnection',
    'tonConnect_disconnect',
    'standard:disconnect',
    'tron_sendRawTransaction',
  ]) {
    assert.equal(walletRequestKind(method), undefined);
  }
});

test('a passive call or a broadcast tells the worker nothing', async () => {
  let told = 0;
  const { deps } = makeDeps({
    walletRequest: () => {
      told++;
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  for (const method of [
    'eth_accounts',
    'eth_chainId',
    'tron_sendRawTransaction',
  ]) {
    await router.handleRpc(port, connectOf('evm', method));
  }
  assert.equal(told, 0);
});

test('the worker hears whether the requesting page is still open', async () => {
  let portOpen: (() => boolean) | undefined;
  let answer: (r: Response) => void = () => undefined;
  const { deps } = makeDeps({
    send: () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    walletRequest: (_o, _t, _k, _s, open) => {
      portOpen = open;
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  const call = router.handleRpc(port, connectOf('evm', 'wallet_watchAsset'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(portOpen?.(), true);
  router.dropPort(port);
  assert.equal(portOpen?.(), false);
  answer(okResponse(true));
  await call;
});

// Every method name the in-page providers send, read from their sources, so a
// method added to a provider without a decision here fails this test: it
// either asks the person (and has a kind) or is listed as asking nothing.
const PROVIDER_SOURCES = [
  'src/inpage/evm_provider.ts',
  'src/protocol/evm_wire_params.ts',
  'src/inpage/solana_wallet.ts',
  'src/inpage/sui_wallet.ts',
  'src/inpage/tron_provider.ts',
  'src/inpage/tonconnect_bridge.ts',
];

const METHOD_LITERAL =
  /'((?:eth|personal|wallet|net|tron|tonConnect)_[A-Za-z0-9_]+|(?:standard|solana|sui):[A-Za-z]+)'/g;

// The names in those sources that ask the person nothing: passive reads,
// a restore, a disconnect, a broadcast of a signed transaction, the
// Wallet-Standard events feature, and chain identifiers.
const ASKS_NOTHING: ReadonlySet<string> = new Set([
  'eth_accounts',
  'eth_chainId',
  'eth_coinbase',
  'net_version',
  'standard:disconnect',
  'standard:events',
  'solana:mainnet',
  'solana:devnet',
  'sui:mainnet',
  'tonConnect_restoreConnection',
  'tonConnect_disconnect',
  'tron_sendRawTransaction',
]);

test('every method an in-page provider sends either has a kind or asks the person nothing', () => {
  const kinded = new Set<string>();
  for (const file of PROVIDER_SOURCES) {
    const src = readFileSync(path.join(__dirname, '..', file), 'utf8');
    const names = [...src.matchAll(METHOD_LITERAL)].map((m) => m[1]);
    assert.ok(names.length > 0, `${file} names no method`);
    for (const name of names) {
      const kind = walletRequestKind(name);
      if (ASKS_NOTHING.has(name)) {
        assert.equal(kind, undefined, `${file}: ${name} asks nothing`);
      } else {
        assert.notEqual(kind, undefined, `${file}: ${name} has no kind`);
        kinded.add(name);
      }
    }
  }
  // The walk found every connect, switch and sign the lists above name, but
  // for the ones the EVM provider forwards as the dApp names them
  // (wallet_requestPermissions, an add-chain, a watch-asset).
  for (const [, method] of [...CONNECTS, ...SWITCHES, ...SIGNS]) {
    if (method !== 'wallet_requestPermissions') {
      assert.ok(kinded.has(method), `no provider sends ${method}`);
    }
  }
});

test('the request settles once its answer is in, whether the desktop answered or failed', async () => {
  let answer: (r: Response) => void = () => undefined;
  let settledSeen = false;
  const { deps } = makeDeps({
    send: () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    walletRequest: (_o, _t, _k, settled) => {
      void settled.then(() => {
        settledSeen = true;
      });
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  const call = router.handleRpc(port, connectOf('evm', 'personal_sign'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settledSeen, false);
  answer(okResponse('0xsig'));
  await call;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settledSeen, true);
  assert.equal(asResult(port.sent[0]).result, '0xsig');

  let failedSettled = false;
  const failing = new BackgroundRouter(
    makeDeps({
      send: () => Promise.reject(new Error('cannot reach the desktop')),
      walletRequest: (_o, _t, _k, settled) => {
        void settled.then(() => {
          failedSettled = true;
        });
      },
    }).deps
  );
  const fport = boundPort(failing);
  await failing.handleRpc(fport, connectOf('evm', 'personal_sign'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(failedSettled, true);
  assert.equal(asResult(fport.sent[0]).error?.code, ErrorCode.Disconnected);
});

test('a worker hook that throws never stops the request', async () => {
  const { deps, sent } = makeDeps({
    walletRequest: () => {
      throw new Error('broken hook');
    },
  });
  const router = new BackgroundRouter(deps);
  const port = boundPort(router);
  await router.handleRpc(port, connectOf('evm', 'personal_sign'));
  assert.equal(sent.length, 1);
  assert.equal(asResult(port.sent[0]).result, 'OK');
});
