// The pure routing / decision core of the MV3 service worker, extracted from the
// browser glue in background.ts so it is unit-tested. It owns the per-origin port
// registry and the protocol-compatibility verdict, and decides — with NO
// `browser.*` dependency — how a page RPC is answered and where a desktop push is
// delivered. background.ts injects the transport `send`, the `iid` accessor and
// the `newRid` factory, and wires the browser listeners to these methods.

import {
  PortHello,
  PortRequest,
  PortResult,
  WalletNoticeKind,
  requestFieldsProblem,
} from '../protocol/bridge';
import {
  ErrorCode,
  Event,
  Request,
  Response,
  VersionVerdict,
  makeRequest,
  versionErrorMessage,
} from '../protocol/envelope';
import { PortPoster, postToPort } from './post_to_port';
import { SenderLike, contentPortOrigin } from './sender_policy';

export { versionErrorMessage };

// The service-worker collaborators the router needs but that depend on the
// browser / transport — injected so the router stays testable.
export interface RouterDeps {
  // Round-trip a wire frame to the desktop (WsClient.send).
  send(wire: Request): Promise<Response>;
  // The persisted extension instance id (getInstanceId, cached).
  iid(): Promise<string>;
  // A fresh per-request id (uuidv4).
  newRid(): string;
  // A dApp's connect was answered Disconnected (4900): the desktop could not be
  // reached for it, or it could not prove the pairing. Called once per such
  // attempt, after the dApp has its answer, with the origin of the port it came
  // on and the tab the browser says that port is in (undefined: none named);
  // the worker decides whether to show the toolbar popup.
  desktopUnreachable?(origin: string, tabId: number | undefined): void;
  // A request the desktop may ask the person about in its own window (a
  // connect, a chain switch, a sign, an add-chain or a watch-asset) is going to
  // it. Called once per such request, just before it is sent, with the origin
  // of its port, the tab its sender is in (undefined: none named), its kind,
  // `settled`, which resolves once the request has its answer, whatever it is,
  // and `portOpen`, false once the page that sent it went away; the worker
  // decides whether to show the toolbar popup.
  walletRequest?(
    origin: string,
    tabId: number | undefined,
    kind: WalletNoticeKind,
    settled: Promise<void>,
    portOpen: () => boolean
  ): void;
}

// The requests a dApp sends to connect, one per provider. Only these may raise
// the not-connected popup when the desktop cannot be reached: a passive read
// (eth_accounts, eth_chainId) or a chain switch never does, so a page polling
// on a timer raises nothing.
const CONNECT_METHODS: ReadonlySet<string> = new Set([
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'standard:connect',
  'tonConnect_connect',
  'tron_requestAccounts',
]);

// The requests the desktop asks the person to sign or send, one or more per
// provider. With the connects above, a chain switch and the reviews below they
// may raise the switch-to-the-wallet popup; a broadcast of a transaction the
// page already signed (tron_sendRawTransaction) asks the person nothing, so it
// raises nothing.
const SIGN_METHODS: ReadonlySet<string> = new Set([
  'personal_sign',
  'eth_signTypedData_v4',
  'eth_sendTransaction',
  'solana:signMessage',
  'solana:signTransaction',
  'solana:signAndSendTransaction',
  'sui:signPersonalMessage',
  'sui:signTransaction',
  'sui:signAndExecuteTransaction',
  'tonConnect_sendTransaction',
  'tonConnect_signData',
  'tron_signMessageV2',
  'tron_signTransaction',
]);

// The requests the desktop asks the person to review and accept: a chain to
// add (EIP-3085) and a token to watch (EIP-747).
const REVIEW_METHODS: ReadonlySet<string> = new Set([
  'wallet_addEthereumChain',
  'wallet_watchAsset',
]);

// An EVM chain switch. The desktop answers one at once when the site is
// already connected on the chain it switches to, and otherwise asks the person
// to pick a wallet (a site connected on another chain is asked too), so the
// popup's grace keeps it closed only when nothing is asked.
const CHAIN_SWITCH_METHOD = 'wallet_switchEthereumChain';

// What the desktop may ask the person about a request: to pick a wallet, to
// sign, to review it, or nothing (undefined).
export function walletRequestKind(
  method: string
): WalletNoticeKind | undefined {
  if (CONNECT_METHODS.has(method) || method === CHAIN_SWITCH_METHOD) {
    return 'connect';
  }
  if (SIGN_METHODS.has(method)) {
    return 'sign';
  }
  return REVIEW_METHODS.has(method) ? 'review' : undefined;
}

export class BackgroundRouter {
  // The origin the browser attests for each open content port (its sender), set
  // when the port connects.
  private readonly attested = new Map<PortPoster, string>();
  // The tab the browser says each open content port is in, when it names one.
  private readonly tabs = new Map<PortPoster, number>();
  // The ports bound by a `hello` that named their attested origin, with that
  // origin: an unsolicited event reaches only the page(s) it concerns, and a
  // request is sent to the desktop under this origin and no other.
  private readonly portOrigins = new Map<PortPoster, string>();
  // The latest protocol-compatibility verdict; a major mismatch fails a request
  // fast, before a desktop round-trip.
  private verdict: VersionVerdict | undefined;

  constructor(private readonly deps: RouterDeps) {}

  // A content port as it connects: the origin the browser attests for its sender
  // (sender_policy.ts). False when the sender is not a content script in a tab's
  // top frame; the caller then closes the port.
  openPort(port: PortPoster, sender: SenderLike | undefined): boolean {
    const origin = contentPortOrigin(sender);
    if (origin === undefined) {
      return false;
    }
    this.attested.set(port, origin);
    const tabId = (sender?.tab as { id?: unknown }).id;
    if (typeof tabId === 'number') {
      this.tabs.set(port, tabId);
    }
    return true;
  }

  // The content script's `hello` names the origin it stamped. The port is bound,
  // and starts receiving the pushes for that origin, only when the stamp is the
  // origin the browser attested: a mismatch means the renderer is lying about its
  // page, and the caller closes the port. A frame's stamp is never what is
  // trusted; the attested origin is.
  handleHello(port: PortPoster, hello: PortHello): boolean {
    const attested = this.attested.get(port);
    const claimed: unknown =
      typeof hello === 'object' && hello !== null ? hello.origin : undefined;
    if (attested === undefined || claimed !== attested) {
      return false;
    }
    this.portOrigins.set(port, attested);
    return true;
  }

  dropPort(port: PortPoster): void {
    this.attested.delete(port);
    this.tabs.delete(port);
    this.portOrigins.delete(port);
  }

  // Update the compatibility verdict the version fail-fast gate reads; also read
  // back by the popup status reply, so the verdict lives in one place.
  setVerdict(verdict: VersionVerdict | undefined): void {
    this.verdict = verdict;
  }

  get compatibilityVerdict(): VersionVerdict | undefined {
    return this.verdict;
  }

  // An event the desktop pushed → forward it to every content port serving its
  // target origin. A page never sees another origin's event.
  routeEvent(ev: Event): void {
    if (!ev.origin) {
      return;
    }
    for (const [port, origin] of this.portOrigins) {
      if (origin === ev.origin) {
        postToPort(port, {
          kind: 'event',
          ns: ev.ns,
          chain: ev.chain,
          event: ev.event,
          data: ev.data,
        });
      }
    }
  }

  // page (via content) → desktop → page. The wire iid/rid and the v2 framing are
  // added here; the page only ever supplied { ns, method, params, chain }, and the
  // origin is the port's, which the browser attested.
  async handleRpc(port: PortPoster, req: PortRequest): Promise<void> {
    // The frame crossed a realm boundary, so its declared type is a claim. With
    // no string id there is nothing to answer it by: it is dropped.
    if (typeof (req.id as unknown) !== 'string') {
      return;
    }
    // The request is sent under the origin its port was bound to, which the
    // browser attested; the frame's own stamp must name the same one. A port
    // that is not bound, or a frame naming another origin, is a renderer acting
    // as a site it is not, and nothing of it reaches the desktop.
    const origin = this.portOrigins.get(port);
    if (origin === undefined || req.origin !== origin) {
      this.replyError(port, req.id, {
        code: ErrorCode.MalformedRequest,
        message: 'request origin is not the origin of its page',
      });
      return;
    }
    try {
      // Fail fast on a known protocol incompatibility — never forward to a desktop
      // we cannot safely talk to (the desktop also gates with VersionIncompatible;
      // this avoids the round-trip and gives an actionable message).
      if (this.verdict && !this.verdict.compatible) {
        this.replyError(port, req.id, {
          code: ErrorCode.VersionIncompatible,
          message: versionErrorMessage(this.verdict),
        });
        return;
      }
      // Defense-in-depth: the content script already refuses these, but the SW
      // re-checks so neither a `sys` control-plane frame nor one the desktop
      // cannot parse ever reaches the socket, whatever port path brought it in.
      const problem = requestFieldsProblem(req);
      if (problem !== undefined) {
        this.replyError(port, req.id, {
          code: ErrorCode.MalformedRequest,
          message: problem,
        });
        return;
      }
      const wire = makeRequest(
        await this.deps.iid(),
        this.deps.newRid(),
        req.ns,
        origin,
        req.method,
        req.params,
        req.chain
      );
      const resp = await this.sendWatched(wire, port, origin, req.method);
      postToPort(port, {
        kind: 'rpc-result',
        id: req.id,
        ok: resp.ok,
        result: resp.result,
        error: resp.error,
      });
      if (!resp.ok && resp.error?.code === ErrorCode.Disconnected) {
        this.connectFailed(port, origin, req);
      }
    } catch (e) {
      this.replyError(port, req.id, {
        code: ErrorCode.Disconnected,
        message: e instanceof Error ? e.message : 'transport error',
      });
      this.connectFailed(port, origin, req);
    }
  }

  // Send `wire`, and tell the worker first when it is a request the desktop
  // asks the person about, with a promise that settles with its answer.
  private async sendWatched(
    wire: Request,
    port: PortPoster,
    origin: string,
    method: string
  ): Promise<Response> {
    const kind = walletRequestKind(method);
    if (kind === undefined || !this.deps.walletRequest) {
      return this.deps.send(wire);
    }
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    try {
      this.deps.walletRequest(origin, this.tabs.get(port), kind, settled, () =>
        this.attested.has(port)
      );
    } catch {
      // The popup is a hint: the request goes out whatever happened to it.
    }
    try {
      return await this.deps.send(wire);
    } finally {
      settle();
    }
  }

  private connectFailed(
    port: PortPoster,
    origin: string,
    req: PortRequest
  ): void {
    if (CONNECT_METHODS.has(req.method)) {
      this.deps.desktopUnreachable?.(origin, this.tabs.get(port));
    }
  }

  private replyError(
    port: PortPoster,
    id: string,
    error: NonNullable<PortResult['error']>
  ): void {
    postToPort(port, { kind: 'rpc-result', id, ok: false, error });
  }
}
