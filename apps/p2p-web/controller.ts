import {
  activeTCP,
  directTCPPolicy,
  ipv6AttemptMs,
  OrderedTCPRoutes,
  remoteDescription,
  withoutCandidates,
} from './direct-tcp.js';
import { t as tr, has as trHas, setLocale, getLocale } from '../../packages/i18n/src/share.mjs';
import { createAppStore, type AppStore } from './store.js';

type ShareInfo = { control: boolean; deviceName: string; expiresAt: number };
type GuestGrant = ShareInfo & { ticket: string };
type JoinIntro = { key?: string; text?: string } | null;

export type ShareElements = {
  video?: HTMLVideoElement | null;
  viewer?: HTMLElement | null;
  mirrorUnit?: HTMLElement | null;
  toolbar?: HTMLElement | null;
  textForm?: HTMLFormElement | null;
  phoneText?: HTMLInputElement | null;
};

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = '',
  ) {
    super(message);
  }
}

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(path, {
    credentials: 'omit',
    cache: 'no-store',
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const value = await response.json();
  if (!response.ok)
    throw new RequestError(value.error || tr('share.error.requestFailed'), response.status, value.code || '');
  return value;
}

const unlockMessages: Record<string, string> = {
  retry: 'share.unlock.retry',
  limit: 'share.unlock.limited',
  invalid: 'share.unlock.invalid',
  wait: 'share.unlock.wait',
  unknown: 'share.unlock.unknown',
};

export class ShareController {
  readonly store: AppStore;
  readonly trace: string[] = [];

  private elements: ShareElements = {};
  private observers: ResizeObserver[] = [];
  private started = false;

  private joinTitleKey = 'share.join.connectingPhone';
  private joinIntro: JoinIntro = null;
  private showJoinButton = false;

  private room: string | undefined;
  private servicePath = '';
  private invitationKey: string | null = null;
  private opening: AbortController | null = null;
  private pageActive = true;

  private pc: RTCPeerConnection | null = null;
  private ws: WebSocket | null = null;
  private dc: RTCDataChannel | null = null;
  private grant: GuestGrant | null = null;
  private stopped = true;
  private offering = false;
  private recovering = false;
  private exhausted = false;
  private pending: RTCIceCandidateInit[] = [];
  private tcpRoutes = new OrderedTCPRoutes();
  private routeTimer = 0;
  private remoteReady: RTCPeerConnection | null = null;
  private selectedPath = '';
  private heartbeat = 0;
  private monitor = 0;
  private reconnectTimer = 0;
  private signalTimer = 0;
  private retries = 0;
  private recoveryStarted = 0;
  private signalFailures = 0;
  private peerGeneration = '';
  private signalCloseCode = 0;
  private peerStarted = 0;
  private lastViewerReport = 0;
  private lastKeyframe = 0;
  private dimensions = { width: 0, height: 0 };
  private pointer: { id: number; x: number; y: number } | null = null;
  private moveFrame = 0;
  private layoutFrame = 0;
  private statsPeer: RTCPeerConnection | null = null;
  private lastVideoStats: {
    time: number;
    frames: number;
    received: number;
    delay: number;
    samples: number;
  } | null = null;
  private decodeStalledSince = 0;
  private transportStatus = 'share.status.connecting';
  private showRetry = false;
  private hasPicture = false;
  private playError = '';
  private canUnlock = false;
  private deviceBusy = false;
  private deviceLocked = false;
  private unlockPending = false;
  private managedControl = false;
  private controlLease = '';
  private ownershipPending = false;
  private ownershipMessage = '';
  private unlockTimer = 0;
  private unlockLimited = false;
  private unlockNotice: { message: string; error: boolean } | null = null;
  private unlockOpen = false;
  private inlineFullscreen = false;

  constructor() {
    const preference = new URLSearchParams(location.search).get('lang') || 'system';
    setLocale(preference, navigator.language);
    this.store = createAppStore(getLocale());
    this.applyDocumentLanguage();
  }

  attachElements(elements: ShareElements) {
    for (const observer of this.observers) observer.disconnect();
    this.observers = [];
    this.elements = elements;
    if (typeof ResizeObserver !== 'undefined')
      for (const element of [elements.viewer, elements.mirrorUnit, elements.toolbar, elements.textForm])
        if (element) {
          const observer = new ResizeObserver(() => this.scheduleFit());
          observer.observe(element);
          this.observers.push(observer);
        }
    this.presentState();
    this.refit();
  }

  start() {
    if (this.started) return;
    this.started = true;
    const shareRoute = location.pathname.match(/^(\/p2p)?\/s\/([A-Za-z0-9_-]{24})$/);
    this.servicePath = shareRoute?.[1] || (location.pathname.startsWith('/p2p/') ? '/p2p' : '');
    this.room = shareRoute?.[2];
    this.invitationKey = new URLSearchParams(location.hash.slice(1)).get('key');
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    this.installGlobalListeners();
    if (!this.room) {
      this.joinTitleKey = 'share.pageTitle';
      this.joinIntro = { key: 'share.join.openLink' };
      this.showJoinButton = false;
      this.renderJoinPanel();
    } else {
      void this.openShare();
    }
  }

  private applyDocumentLanguage() {
    if (typeof document === 'undefined') return;
    if (document.documentElement) document.documentElement.lang = getLocale();
    document.title = tr('share.pageTitle');
  }

  private record(value: string) {
    this.trace.push(value);
    if (this.trace.length > 60) this.trace.shift();
  }

  private errorText(error: unknown) {
    if (error instanceof RequestError)
      return error.code && trHas(error.code) ? tr(error.code) : error.message;
    return tr('share.error.requestFailed');
  }

  private localizeMessage(value: string) {
    return value && trHas(value) ? tr(value) : value;
  }

  private deviceName() {
    const name = this.grant?.deviceName?.trim();
    return name && name !== 'Android 手机' ? name : tr('share.device.androidPhone');
  }

  private renderJoinPanel() {
    const intro = this.joinIntro?.key ? tr(this.joinIntro.key) : this.joinIntro?.text;
    const join = this.store.getState().join;
    this.store.getState().patch({
      join: {
        ...join,
        title: tr(this.joinTitleKey),
        intro: intro || '',
        introHidden: !intro,
        buttonVisible: this.showJoinButton,
      },
    });
  }

  switchLanguage() {
    this.store.getState().patch({ menuOpen: false });
    const next = getLocale() === 'zh-CN' ? 'en' : 'zh-CN';
    setLocale(next, navigator.language);
    this.store.getState().setLocale(next);
    this.applyDocumentLanguage();
    this.renderJoinPanel();
    if (this.store.getState().viewerVisible) {
      this.store.getState().patch({ deviceName: this.deviceName() });
      this.presentState();
      this.updateExpiry();
      this.syncFullscreen();
      if (this.store.getState().detailsOpen) void this.stats().catch(() => {});
    }
  }

  private signal(data: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
  }

  private channelReady() {
    return (
      !this.stopped &&
      !this.recovering &&
      this.pc?.connectionState === 'connected' &&
      this.dc?.readyState === 'open'
    );
  }

  private ready() {
    return this.channelReady() && !this.deviceBusy && !this.unlockPending;
  }

  private closeUnlock() {
    this.unlockOpen = false;
    this.unlockNotice = null;
    const unlock = this.store.getState().unlock;
    this.store.getState().patch({ unlockPassword: '', unlock: { ...unlock, open: false } });
  }

  private updateUnlockInput() {
    const busy = this.deviceBusy || this.unlockPending;
    const current = this.store.getState();
    const message = this.unlockPending
      ? tr('share.unlock.pending')
      : this.deviceBusy
        ? tr('share.unlock.checking')
        : this.localizeMessage(this.unlockNotice?.message || '') ||
          (this.unlockLimited ? tr('share.unlock.limited') : '');
    this.store.getState().patch({
      unlock: {
        ...current.unlock,
        inputDisabled: busy || this.unlockLimited,
        submitDisabled: busy,
        cancelDisabled: this.unlockPending,
        submitLabel: this.unlockPending
          ? current.unlock.submitLabel
          : tr(current.unlockPassword ? 'share.unlock.submitUnlock' : 'share.unlock.submitWake'),
        hint: tr(this.unlockLimited ? 'share.unlock.hintLimited' : 'share.unlock.hint'),
        feedback: message,
        feedbackError: !busy && (this.unlockNotice?.error ?? this.unlockLimited),
      },
    });
  }

  closeText() {
    this.store.getState().patch({ textFormVisible: false });
    if (this.elements.phoneText && document.activeElement === this.elements.phoneText)
      this.elements.phoneText.blur();
    this.positionTextForm();
  }

  openText() {
    if (this.store.getState().textFormVisible) return;
    this.closeUnlock();
    this.store.getState().patch({ textFormVisible: true });
    this.positionTextForm();
  }

  private pictureIssue() {
    if (!this.hasPicture) return '';
    const video = this.elements.video;
    if (!video) return '';
    if (video.paused) return 'paused';
    const haveCurrentData = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_CURRENT_DATA : 2;
    if (
      video.ended ||
      video.readyState < haveCurrentData ||
      (this.decodeStalledSince && Date.now() - this.decodeStalledSince >= 2500)
    )
      return 'stalled';
    return '';
  }

  private presentState() {
    const connected = this.pc?.connectionState === 'connected' && !this.recovering;
    const gestureNeeded = Boolean(connected && this.playError === 'NotAllowedError');
    const issue = this.pictureIssue();
    const canPlay = Boolean(gestureNeeded || (connected && issue === 'paused'));
    const ownsControl = !this.managedControl || Boolean(this.controlLease && !this.ownershipPending);
    const allowControl = Boolean(
      this.ready() && this.hasPicture && !issue && !this.playError && this.grant?.control && ownsControl,
    );
    const allowUnlock = Boolean(
      this.channelReady() && this.canUnlock && this.grant?.control && !this.managedControl,
    );
    const ownershipHidden = !this.managedControl || !this.grant?.control;
    const ownershipStatus = this.ownershipPending
      ? tr('share.control.pendingLong')
      : this.controlLease
        ? tr('share.control.youControl')
        : this.localizeMessage(this.ownershipMessage) || tr('share.control.viewOnly');
    const unlock = this.store.getState().unlock;
    this.store.getState().patch({
      ownership: {
        hidden: ownershipHidden,
        status: ownershipStatus,
        takeControlHidden: Boolean(this.controlLease),
        takeControlDisabled: this.ownershipPending || !this.ready() || !this.hasPicture,
        takeControlLabel: tr(this.ownershipPending ? 'share.control.pending' : 'share.viewer.takeControl'),
        continueHidden: !this.controlLease,
        continueDisabled: this.ownershipPending || !this.channelReady(),
      },
      video: {
        placeholderHidden: this.hasPicture && Boolean(this.elements.video?.srcObject),
        playVisible: canPlay,
        reconnectVisible: !(canPlay || (!this.showRetry && issue !== 'stalled')),
      },
      controlsHidden: !allowControl,
      toolbarHidden: !allowControl,
      textToggleHidden: !allowControl,
      unlock: {
        ...unlock,
        toggleHidden: !allowUnlock,
        toggleDisabled: this.deviceBusy || this.unlockPending,
      },
    });
    if (!allowControl) {
      this.release();
      this.closeText();
    }
    if (!allowUnlock) this.closeUnlock();
    this.updateUnlockInput();

    let message = tr(this.transportStatus);
    if (connected) {
      if (this.deviceBusy && !this.unlockOpen) message = tr('share.status.checkingPhone');
      else if (gestureNeeded) message = tr('share.status.autoplayPaused');
      else if (this.playError) message = tr('share.status.playbackFailed');
      else if (issue === 'paused') message = tr('share.status.paused');
      else if (issue === 'stalled') message = tr('share.status.stalled');
      else if (this.deviceLocked) message = tr('share.status.locked');
      else if (!this.channelReady()) message = tr('share.status.connectingControl');
      else if (!this.hasPicture) message = tr('share.status.waitingPicture');
      else {
        const path =
          this.selectedPath === 'ipv6' ? 'IPv6' : this.selectedPath === 'ipv4-natmap' ? 'IPv4 NATMap' : 'TCP';
        message =
          tr('share.status.direct', { p0: path }) +
          (this.grant?.control && ownsControl ? '' : tr('share.status.viewOnlySuffix'));
      }
    }
    this.store.getState().patch({
      connection: {
        message,
        error: this.exhausted || Boolean(connected && this.playError && !gestureNeeded),
      },
    });
  }

  private clearUnlockPending() {
    clearTimeout(this.unlockTimer);
    this.unlockPending = false;
  }

  private resetViewer(keepText = false) {
    this.hasPicture = false;
    if (this.elements.video) this.elements.video.srcObject = null;
    this.dimensions = { width: 0, height: 0 };
    this.lastVideoStats = null;
    this.decodeStalledSince = 0;
    this.store.getState().patch({
      stage: { ...this.store.getState().stage, ratio: '', width: '' },
    });
    this.playError = '';
    this.showRetry = false;
    this.store.getState().patch({ networkHelp: { hidden: true, text: '' }, diagnostics: [] });
    if (!keepText) this.store.getState().setTextValue('');
    this.closeText();
    this.closeUnlock();
    this.clearUnlockPending();
    this.canUnlock = this.deviceBusy = this.deviceLocked = this.unlockLimited = false;
    this.managedControl = this.ownershipPending = false;
    this.controlLease = this.ownershipMessage = '';
    this.pointer = null;
  }

  private suspend(message: string) {
    this.release();
    this.recovering = true;
    this.transportStatus = message;
    this.playError = '';
    this.presentState();
  }

  private fitVideo(width: number, height: number) {
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const stage = this.store.getState().stage;
      this.store.getState().patch({ stage: { ...stage, ratio: String(width / height) } });
      this.scheduleFit();
    }
  }

  private fitViewer() {
    if (!this.store.getState().viewerVisible) return;
    const mirrorUnit = this.elements.mirrorUnit;
    if (!mirrorUnit) return;
    const area = mirrorUnit.getBoundingClientRect();
    const toolbar = this.elements.toolbar;
    const toolbarHeight = toolbar && !toolbar.hidden ? toolbar.getBoundingClientRect().height : 0;
    const ratio =
      this.dimensions.width > 0 && this.dimensions.height > 0
        ? this.dimensions.width / this.dimensions.height
        : 0.4615;
    const width = Math.min(area.width, Math.max(0, area.height - toolbarHeight) * ratio);
    if (width > 0) {
      const stage = this.store.getState().stage;
      this.store.getState().patch({ stage: { ...stage, width: `${Math.floor(width)}px` } });
    }
  }

  private scheduleFit() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = requestAnimationFrame(() => this.fitViewer());
  }

  private positionTextForm() {
    if (!this.store.getState().textFormVisible) {
      const stage = this.store.getState().stage;
      this.store.getState().patch({ stage: { ...stage, keyboardRoom: '' } });
      return;
    }
    const viewport = window.visualViewport;
    const covered = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    const stage = this.store.getState().stage;
    this.store.getState().patch({ stage: { ...stage, keyboardRoom: `${Math.round(covered)}px` } });
    this.scheduleFit();
  }

  private refit() {
    this.fitViewer();
    this.scheduleFit();
    window.setTimeout(() => this.fitViewer(), 50);
  }

  private playVideo(connection = this.pc) {
    const video = this.elements.video;
    if (!video) return Promise.resolve();
    const stream = video.srcObject;
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    return video.play().catch((error: DOMException) => {
      if (connection !== this.pc || this.stopped || this.recovering || !stream || stream !== video.srcObject)
        return;
      this.playError = error.name || 'PlaybackError';
      this.record('play: ' + this.playError);
      if (this.playError !== 'NotAllowedError') this.showRetry = true;
      this.presentState();
    });
  }

  private attachVideo(connection: RTCPeerConnection, track: MediaStreamTrack) {
    if (connection !== this.pc || this.stopped) return;
    const video = this.elements.video;
    if (!video) return;
    const stream = video.srcObject as MediaStream | null;
    if (!stream?.getTracks().includes(track)) {
      video.srcObject = new MediaStream([track]);
      void this.playVideo(connection);
    } else if (video.paused && !this.playError) {
      void this.playVideo(connection);
    }
  }

  private resumePicture(connection: RTCPeerConnection) {
    if (connection !== this.pc || this.stopped || connection.connectionState !== 'connected') return;
    const track = connection
      .getReceivers()
      .find((r) => r.track.kind === 'video' && r.track.readyState === 'live')?.track;
    if (track) this.attachVideo(connection, track);
    this.presentState();
  }

  private send(data: Record<string, unknown>) {
    if (!this.ready() || !this.grant?.control || !this.dc) return false;
    if (this.managedControl && (!this.controlLease || this.ownershipPending)) return false;
    const releasing = data.type === 'touch' && data.action === 'up';
    if (!releasing && (!this.hasPicture || this.playError || this.pictureIssue())) return false;
    if (this.dc.bufferedAmount > 32768 && data.type === 'touch' && data.action === 'move') return false;
    try {
      this.dc.send(JSON.stringify({ ...data, ...(this.managedControl ? { lease: this.controlLease } : {}) }));
      return true;
    } catch {
      return false;
    }
  }

  private onDeviceStatus(data: { canUnlock?: boolean; state?: string; locked?: boolean }) {
    this.canUnlock = data.canUnlock === true;
    const busy = data.state === 'checking' || data.state === 'unlocking';
    if (busy) this.release();
    this.deviceBusy = busy;
    if (!busy) {
      const requested = this.unlockPending;
      this.clearUnlockPending();
      if (typeof data.locked === 'boolean') this.deviceLocked = data.locked;
      if (data.state === 'unlocked') {
        this.deviceLocked = false;
        this.closeUnlock();
      }
      if (data.state === 'limit') this.unlockLimited = true;
      if (requested && this.unlockOpen) {
        const error = unlockMessages[data.state || ''];
        if (error) this.unlockNotice = { message: error, error: true };
        else if (data.state === 'locked')
          this.unlockNotice = { message: 'share.unlock.awakeLocked', error: false };
      }
    }
    this.presentState();
  }

  private async offer() {
    if (!this.pc || this.offering || this.stopped || this.ws?.readyState !== WebSocket.OPEN) return;
    const connection = this.pc,
      generation = this.peerGeneration;
    this.offering = true;
    try {
      const description = await connection.createOffer();
      if (connection !== this.pc) return;
      await connection.setLocalDescription(description);
      if (connection === this.pc)
        this.signal({ type: 'offer', generation, sdp: withoutCandidates(description.sdp || '') });
    } finally {
      if (connection === this.pc) this.offering = false;
    }
  }

  private async addRemoteTCP(connection: RTCPeerConnection, candidates: RTCIceCandidateInit[]) {
    for (const candidate of candidates) {
      if (connection !== this.pc || this.stopped) return;
      await connection.addIceCandidate(candidate);
    }
  }

  private ipv4Fallback(connection: RTCPeerConnection, reason: string) {
    if (
      connection !== this.pc ||
      this.stopped ||
      connection.connectionState === 'connected' ||
      this.tcpRoutes.phase === 'ipv4'
    )
      return;
    this.record('IPv4 fallback: ' + reason);
    const candidates = this.tcpRoutes.fallback();
    this.transportStatus = 'share.status.connectingIPv4';
    this.presentState();
    void this.addRemoteTCP(connection, candidates).catch(() => {
      if (connection === this.pc) this.connectionError();
    });
  }

  private async receiveTCP(connection: RTCPeerConnection, candidate: RTCIceCandidateInit) {
    const phase = this.tcpRoutes.phase;
    await this.addRemoteTCP(connection, this.tcpRoutes.receive(candidate));
    if (connection === this.pc && phase !== this.tcpRoutes.phase) {
      clearTimeout(this.routeTimer);
      this.transportStatus = 'share.status.connectingIPv4';
      this.presentState();
    }
  }

  private makePeer(message = 'share.status.connectingIPv6') {
    this.record('makePeer');
    this.release();
    const generation = (this.peerGeneration = crypto.randomUUID());
    this.peerStarted = Date.now();
    this.lastViewerReport = this.lastKeyframe = 0;
    this.pending = [];
    clearTimeout(this.routeTimer);
    this.tcpRoutes = new OrderedTCPRoutes();
    this.remoteReady = null;
    this.selectedPath = '';
    this.offering = this.recovering = false;
    this.transportStatus = message;
    this.resetViewer(true);
    const oldPeer = this.pc;
    const connection = (this.pc = new RTCPeerConnection({
      iceServers: [],
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
    }));
    oldPeer?.close();
    connection.addTransceiver('video', { direction: 'recvonly' });
    const channel = (this.dc = connection.createDataChannel('control', { ordered: true }));
    channel.onopen = () => {
      if (connection !== this.pc || this.stopped) return;
      this.retries = 0;
      this.recoveryStarted = 0;
      this.recovering = false;
      this.resumePicture(connection);
    };
    const channelLost = () => {
      if (connection !== this.pc || this.stopped) return;
      this.showRetry = true;
      this.suspend('share.status.controlChannelLost');
    };
    channel.onclose = channel.onerror = channelLost;
    channel.onmessage = (event) => {
      if (connection !== this.pc || this.stopped) return;
      try {
        const data = JSON.parse(event.data);
        if (
          data.type === 'transport-route' &&
          data.protocol === 'tcp' &&
          ['ipv6', 'ipv4-natmap'].includes(data.path)
        ) {
          this.selectedPath = data.path;
          this.presentState();
        }
        if (data.type === 'screen') {
          this.dimensions = { width: data.width, height: data.height };
          this.fitVideo(this.dimensions.width, this.dimensions.height);
        }
        if (data.type === 'device-status') this.onDeviceStatus(data);
        if (data.type === 'control-state' && data.managed === true) {
          this.release();
          this.managedControl = true;
          this.controlLease = data.mode === 'control' && typeof data.lease === 'string' ? data.lease : '';
          this.ownershipPending = Boolean(data.request);
          this.ownershipMessage = typeof data.message === 'string' ? data.message : '';
          this.presentState();
        }
        if (data.type === 'ended') this.finish('share.status.shareEnded');
      } catch {}
    };
    connection.ontrack = (event) => {
      if (connection !== this.pc || this.stopped) return;
      this.record('track');
      const receiver = event.receiver as RTCRtpReceiver & {
        jitterBufferTarget?: number;
        playoutDelayHint?: number;
      };
      try {
        if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 30;
        if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0.03;
      } catch {}
      this.attachVideo(connection, event.track);
    };
    connection.onicecandidate = (event) => {
      if (connection !== this.pc || this.stopped) return;
      if (!event.candidate) this.signal({ type: 'ice', generation, candidate: { candidate: '' } });
      else if (activeTCP(event.candidate.candidate))
        this.signal({ type: 'ice', generation, candidate: event.candidate.toJSON() });
    };
    connection.oniceconnectionstatechange = () => {
      if (connection !== this.pc || this.stopped) return;
      if (['connected', 'completed'].includes(connection.iceConnectionState)) {
        clearTimeout(this.routeTimer);
        clearTimeout(this.reconnectTimer);
        this.retries = 0;
        this.recoveryStarted = 0;
        this.recovering = false;
        this.resumePicture(connection);
      }
      if (connection.iceConnectionState === 'disconnected') {
        this.suspend('share.status.recovering');
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = window.setTimeout(() => this.recover(), 3000);
      }
      if (connection.iceConnectionState === 'failed') this.recover();
    };
    connection.onconnectionstatechange = () => {
      if (connection !== this.pc || this.stopped) return;
      this.record('pc: ' + connection.connectionState);
      if (connection.connectionState === 'connected') {
        this.recovering = false;
        this.resumePicture(connection);
      } else if (['disconnected', 'failed', 'closed'].includes(connection.connectionState)) {
        this.suspend('share.status.recovering');
      }
      void this.stats().catch(() => {});
    };
    const self = this;
    (window as any).__p2p = {
      get pc() {
        return self.pc;
      },
      get dc() {
        return self.dc;
      },
      send: (data: Record<string, unknown>) => self.send(data),
      offer: () => self.offer(),
      trace: self.trace,
      get dimensions() {
        return self.dimensions;
      },
    };
    this.presentState();
  }

  private connectionError() {
    this.exhausted = true;
    this.showRetry = true;
    this.suspend('share.status.directNotEstablished');
  }

  private recover(reason: 'failure' | 'mapping' = 'failure') {
    if (this.stopped || !this.pc || (this.exhausted && reason !== 'mapping')) return;
    const now = Date.now();
    this.recoveryStarted ||= this.peerStarted || now;
    if (now - this.recoveryStarted >= 60000) {
      this.connectionError();
      return;
    }
    clearTimeout(this.reconnectTimer);
    if (reason === 'mapping') {
      // A new usable mapping deserves an offer even if the preceding endpoint
      // failed. Progress notifications do not spend the failure retry budget.
      this.retries = 0;
      this.exhausted = false;
    } else if (++this.retries > 2) {
      this.connectionError();
      return;
    }
    this.makePeer('share.status.recovering');
    void this.offer().catch(() => this.connectionError());
  }

  private connectSignal() {
    if (this.stopped || !this.grant) return;
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = (this.ws = new WebSocket(
      scheme + '//' + location.host + this.servicePath + '/api/rooms/' + this.room + '/signal',
      ['kaka-p2p', 'ticket.' + this.grant.ticket],
    ));
    socket.onopen = () => {
      if (socket !== this.ws || this.stopped) return;
      this.signalFailures = 0;
      clearInterval(this.heartbeat);
      this.heartbeat = window.setInterval(() => this.signal({ type: 'ping' }), 20000);
    };
    socket.onmessage = async (event) => {
      if (socket !== this.ws || this.stopped) return;
      try {
        const data = JSON.parse(event.data);
        this.record('signal: ' + data.type);
        if (
          ['answer', 'ice'].includes(data.type) &&
          data.generation &&
          data.generation !== this.peerGeneration
        )
          return;
        if ((data.type === 'ready' && data.peer) || (data.type === 'peer-joined' && data.role === 'host')) {
          if (!this.channelReady()) {
            this.exhausted = false;
            this.retries = this.recoveryStarted = 0;
            this.makePeer();
            await this.offer();
          }
        }
        if (data.type === 'ready' && !data.peer && !this.channelReady())
          this.suspend('share.status.waitingSharer');
        if (data.type === 'answer' && this.pc) {
          const connection = this.pc;
          const description = remoteDescription(data.sdp);
          if (data.tcpPlan?.name === directTCPPolicy && data.tcpPlan.ipv6Available === false) {
            this.tcpRoutes.fallback();
            this.transportStatus = data.tcpPlan.ipv4Unstable
              ? 'share.status.natmapUnstable'
              : data.tcpPlan.ipv4Mapped
                ? 'share.status.connectingIPv4'
                : 'share.status.mappingNotReady';
            this.presentState();
          }
          await connection.setRemoteDescription({ type: 'answer', sdp: description.sdp });
          if (connection !== this.pc) return;
          this.remoteReady = connection;
          for (const candidate of [...description.candidates, ...this.pending.splice(0)]) {
            if (connection !== this.pc) return;
            await this.receiveTCP(connection, candidate);
          }
          if (
            this.tcpRoutes.phase === 'ipv6' &&
            !['connected', 'completed'].includes(connection.iceConnectionState)
          )
            this.routeTimer = window.setTimeout(
              () => this.ipv4Fallback(connection, 'IPv6 timed out'),
              ipv6AttemptMs,
            );
          const track = connection.getReceivers().find((r) => r.track.kind === 'video')?.track;
          if (track) this.attachVideo(connection, track);
        }
        if (data.type === 'ice' && this.pc && !/\btyp\s+relay\b/i.test(data.candidate.candidate)) {
          if (this.remoteReady === this.pc) await this.receiveTCP(this.pc, data.candidate);
          else this.pending.push(data.candidate);
        }
        if (data.type === 'restart' && this.pc?.connectionState !== 'connected') this.recover('mapping');
        if (data.type === 'peer-left' && !this.channelReady())
          this.suspend('share.status.waitingSharerReconnect');
        if (data.type === 'ended') this.finish('share.status.shareEnded');
      } catch {
        this.connectionError();
      }
    };
    socket.onclose = (event) => {
      if (socket !== this.ws || this.stopped) return;
      this.signalCloseCode = event.code;
      this.record('signal close: ' + event.code);
      clearInterval(this.heartbeat);
      if (event.code === 4001) {
        this.finish('share.status.shareEnded');
        return;
      }
      if (event.code === 4410) {
        this.finish('share.open.failed', 'share.error.invitationUsed');
        return;
      }
      if (event.code === 4411) {
        this.finish('share.status.disconnected', 'share.status.otherPage');
        return;
      }
      if (event.code === 4409) {
        this.finish('share.status.busy', 'share.status.busyHint');
        return;
      }
      if (!this.channelReady()) {
        if (++this.signalFailures >= 3) {
          this.showRetry = true;
          this.suspend('share.status.retry');
          return;
        }
        this.suspend('share.status.signalLost');
      }
      this.signalTimer = window.setTimeout(() => this.connectSignal(), 2000 + Math.random() * 1000);
    };
  }

  private stopViewer() {
    this.store.getState().patch({ menuOpen: false });
    this.release();
    this.stopped = true;
    clearInterval(this.heartbeat);
    clearInterval(this.monitor);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.signalTimer);
    clearTimeout(this.routeTimer);
    this.remoteReady = null;
    this.signal({ type: 'bye' });
    this.ws?.close();
    this.dc?.close();
    this.pc?.close();
    this.ws = this.dc = this.pc = null;
    this.grant = null;
    this.resetViewer();
    void this.exitFullscreen();
    this.store.getState().patch({ viewerVisible: false });
  }

  private finish(messageKey: string, rejoinHelpKey = '') {
    if (this.stopped) return;
    const canRejoin = messageKey === 'share.status.disconnected' || messageKey === 'share.status.busy';
    if (!canRejoin) this.invitationKey = null;
    this.stopViewer();
    const join = this.store.getState().join;
    this.store.getState().patch({ join: { ...join, visible: true } });
    this.joinTitleKey = messageKey;
    this.joinIntro = rejoinHelpKey
      ? { key: rejoinHelpKey }
      : canRejoin
        ? null
        : { key: 'share.join.rejoinHint' };
    this.showJoinButton = canRejoin;
    this.renderJoinPanel();
  }

  updateExpiry() {
    if (!this.grant) return;
    const left = Math.max(0, Math.ceil((this.grant.expiresAt - Date.now()) / 1000));
    const countdown = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    this.store.getState().patch({
      expiry: tr(left <= 60 ? 'share.status.expirySoon' : 'share.status.expiryLeft', {
        p0: countdown,
      }),
    });
    if (!left) this.finish('share.status.shareExpired');
  }

  private renderDiagnostics(values: string[][]) {
    this.store.getState().patch({ diagnostics: values.map(([key, value]) => [key, value]) });
  }

  private async stats() {
    this.updateExpiry();
    if (!this.pc || this.stopped || this.statsPeer === this.pc) return;
    const connection = this.pc;
    this.statsPeer = connection;
    let report: RTCStatsReport;
    try {
      report = await connection.getStats();
    } finally {
      if (this.statsPeer === connection) this.statsPeer = null;
    }
    if (connection !== this.pc || this.stopped) return;
    let pair: any,
      inbound: any,
      disguised = false;
    const localCandidates: object[] = [],
      remoteCandidates: object[] = [];
    const now = Date.now(),
      shouldReport = now - this.lastViewerReport > 5000;
    const detailsOpen = this.store.getState().detailsOpen;
    report.forEach((item) => {
      if (item.type === 'transport' && item.selectedCandidatePairId)
        pair = report.get(item.selectedCandidatePairId);
      if (item.type === 'inbound-rtp' && item.kind === 'video') inbound = item;
      if (
        item.type === 'local-candidate' &&
        item.candidateType === 'srflx' &&
        ['1.1.1.1', '127.0.0.1', '::1', '0.0.0.0'].includes(item.address || item.ip)
      )
        disguised = true;
      if (shouldReport && detailsOpen && ['local-candidate', 'remote-candidate'].includes(item.type)) {
        (item.type === 'local-candidate' ? localCandidates : remoteCandidates).push({
          type: item.candidateType,
          protocol: item.protocol,
          address: item.address,
          port: item.port,
        });
      }
    });
    const current = {
      time: now,
      frames: inbound?.framesDecoded || 0,
      received: inbound?.framesReceived || 0,
      delay: inbound?.jitterBufferDelay || 0,
      samples: inbound?.jitterBufferEmittedCount || 0,
    };
    const previous = this.lastVideoStats;
    if (inbound) {
      // A static phone can legitimately send no new frames. Look for a decoder
      // that stopped progressing while complete frames were still arriving.
      if (!previous || current.frames !== previous.frames) this.decodeStalledSince = 0;
      else if (Number.isFinite(inbound.framesDecoded) && current.received > previous.received)
        this.decodeStalledSince ||= now;
      this.lastVideoStats = current;
    }
    if (pair) {
      const local = report.get(pair.localCandidateId),
        remote = report.get(pair.remoteCandidateId);
      if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') {
        this.finish('share.status.relayDetected');
        return;
      }
      if (detailsOpen) {
        const span = previous ? current.time - previous.time : 0;
        const frames = previous ? current.frames - previous.frames : 0;
        const samples = previous ? current.samples - previous.samples : 0;
        this.renderDiagnostics([
          [
            tr('share.details.transport'),
            (this.selectedPath === 'ipv6'
              ? 'IPv6 TCP'
              : this.selectedPath === 'ipv4-natmap'
                ? 'IPv4 NATMap TCP'
                : local?.protocol?.toUpperCase() || '—') +
              ' · ' +
              tr('share.details.direct'),
          ],
          [
            tr('share.details.rtt'),
            pair.currentRoundTripTime ? Math.round(pair.currentRoundTripTime * 1000) + ' ms' : '—',
          ],
          [
            tr('share.details.resolution'),
            inbound?.frameWidth ? inbound.frameWidth + ' × ' + inbound.frameHeight : '—',
          ],
          [
            tr('share.details.fps'),
            inbound && span >= 250 && frames >= 0 ? Math.round((frames * 1000) / span) + ' fps' : '—',
          ],
          [
            tr('share.details.buffer'),
            previous && samples > 0
              ? Math.round((1000 * (current.delay - previous.delay)) / samples) + ' ms'
              : '—',
          ],
          [
            tr('share.details.droppedFrames'),
            inbound ? tr('share.details.frames', { p0: String(inbound.framesDropped ?? 0) }) : '—',
          ],
        ]);
      }
    }
    const connected = connection.connectionState === 'connected';
    const age = now - this.peerStarted;
    const video = this.elements.video;
    const hintHidden = !(disguised && !connected && age > 5000);
    this.store.getState().patch({
      networkHelp: {
        hidden: hintHidden,
        text: hintHidden ? this.store.getState().networkHelp.text : tr('share.details.stunWarning'),
      },
    });
    if (shouldReport) {
      this.lastViewerReport = now;
      this.signal({
        type: 'viewer-status',
        status: {
          platform: /iPad|iPhone|iPod/.test(navigator.userAgent)
            ? 'iOS'
            : /Android/.test(navigator.userAgent)
              ? 'Android'
              : 'desktop',
          pc: connection.connectionState,
          ice: connection.iceConnectionState,
          gathering: connection.iceGatheringState,
          signalState: this.ws?.readyState,
          signalCloseCode: this.signalCloseCode,
          transportPolicy: directTCPPolicy,
          routePhase: this.tcpRoutes.phase,
          selectedPath: this.selectedPath,
          ipv6Candidates: this.tcpRoutes.sawIPv6 ? 1 : 0,
          deferredIPv4: this.tcpRoutes.deferred.length,
          requestsSent: pair?.requestsSent || 0,
          responsesReceived: pair?.responsesReceived || 0,
          videoReady: video?.readyState ?? 0,
          paused: video?.paused ?? true,
          framesDecoded: inbound?.framesDecoded || 0,
          framesReceived: inbound?.framesReceived || 0,
          bytesReceived: inbound?.bytesReceived || 0,
          packetsLost: inbound?.packetsLost || 0,
          playError: this.playError,
          localCandidates,
          remoteCandidates,
        },
      });
    }
    if (!connected && age > 25000 && !this.exhausted) {
      this.recover();
      return;
    }
    if (
      connected &&
      !this.hasPicture &&
      age > 8000 &&
      this.dc?.readyState === 'open' &&
      now - this.lastKeyframe > 5000
    ) {
      this.lastKeyframe = now;
      this.dc.send(JSON.stringify({ type: 'request-keyframe' }));
    }
    if (!this.hasPicture && age > 15000) this.showRetry = true;
    this.presentState();
  }

  private startViewer(guest: GuestGrant) {
    this.grant = guest;
    this.stopped = this.recovering = this.exhausted = false;
    this.retries = this.signalFailures = this.signalCloseCode = 0;
    this.recoveryStarted = 0;
    this.transportStatus = 'share.status.connecting';
    this.resetViewer();
    const join = this.store.getState().join;
    this.store.getState().patch({
      deviceName: this.deviceName(),
      join: { ...join, visible: false },
      viewerVisible: true,
    });
    this.scheduleFit();
    this.presentState();
    this.updateExpiry();
    this.connectSignal();
    clearInterval(this.monitor);
    if (!this.stopped) this.monitor = window.setInterval(() => void this.stats().catch(() => {}), 1000);
  }

  async openShare() {
    if (!this.room || !this.pageActive || this.opening) return;
    const path = this.servicePath + '/api/rooms/' + this.room;
    const opening = new AbortController();
    this.opening = opening;
    const current = this.store.getState().join;
    this.store.getState().patch({
      join: { ...current, visible: true, buttonDisabled: true },
    });
    this.joinTitleKey = this.invitationKey ? 'share.join.connectingPhone' : 'share.join.restoring';
    this.joinIntro = null;
    this.showJoinButton = false;
    this.renderJoinPanel();
    try {
      const guest: GuestGrant = await request(path + '/join', {
        method: 'POST',
        body: JSON.stringify({ password: this.invitationKey }),
        signal: opening.signal,
      });
      if (opening.signal.aborted) return;
      this.startViewer(guest);
    } catch (error) {
      if (opening.signal.aborted) return;
      if (this.store.getState().viewerVisible) {
        this.connectionError();
        return;
      }
      const invalid = error instanceof RequestError && [401, 403, 410].includes(error.status);
      if (invalid) this.invitationKey = null;
      this.joinTitleKey = 'share.open.failed';
      if (
        error instanceof RequestError &&
        ['share.error.invitationUsed', 'share.open.incomplete'].includes(error.code)
      )
        this.joinIntro = { key: error.code };
      else if (invalid) this.joinIntro = { key: 'share.open.expired' };
      else if (error instanceof RequestError && error.code) this.joinIntro = { key: error.code };
      else this.joinIntro = { text: this.errorText(error) };
      this.showJoinButton = !invalid;
      this.renderJoinPanel();
    } finally {
      if (this.opening === opening) {
        this.opening = null;
        const join = this.store.getState().join;
        this.store.getState().patch({ join: { ...join, buttonDisabled: false } });
      }
    }
  }

  manualReconnect() {
    this.retries = 0;
    this.recoveryStarted = 0;
    this.exhausted = false;
    clearTimeout(this.reconnectTimer);
    if (this.ws?.readyState !== WebSocket.OPEN) {
      clearTimeout(this.signalTimer);
      this.signalFailures = 0;
      this.showRetry = false;
      this.suspend('share.status.recovering');
      this.connectSignal();
      return;
    }
    this.makePeer('share.status.recovering');
    void this.offer().catch(() => this.connectionError());
  }

  disconnect() {
    this.finish('share.status.disconnected');
  }

  requestOwnership(action: 'takeover' | 'continue') {
    if (!this.managedControl || this.ownershipPending || !this.channelReady() || !this.dc) return;
    this.release();
    try {
      this.dc.send(JSON.stringify({ type: 'control-request', action, lease: this.controlLease }));
      this.controlLease = '';
      this.ownershipPending = true;
      this.presentState();
    } catch {
      this.ownershipMessage = 'share.control.channelLost';
      this.presentState();
    }
  }

  openUnlock() {
    if (!this.ready() || !this.canUnlock || !this.grant?.control) return;
    this.release();
    this.closeText();
    this.unlockOpen = true;
    const unlock = this.store.getState().unlock;
    this.store.getState().patch({ unlock: { ...unlock, open: true } });
    this.updateUnlockInput();
  }

  cancelUnlock() {
    this.closeUnlock();
    this.presentState();
  }

  dismissUnlock() {
    if (!this.unlockPending) {
      this.closeUnlock();
      this.presentState();
    }
  }

  submitUnlock(): 'sent' | 'invalid' | 'ignored' {
    if (!this.unlockOpen || !this.ready() || !this.canUnlock || !this.grant?.control || !this.dc)
      return 'ignored';
    const value = this.store.getState().unlockPassword;
    if (value && !/^[\x20-\x7e]{4,64}$/.test(value)) {
      this.unlockNotice = { message: 'share.unlock.invalidFormat', error: true };
      this.presentState();
      return 'invalid';
    }
    this.release();
    try {
      this.dc.send(JSON.stringify({ type: 'device-unlock', password: btoa(value) }));
      this.unlockPending = true;
      this.unlockNotice = null;
      this.unlockTimer = window.setTimeout(() => {
        this.unlockPending = this.deviceBusy = false;
        this.unlockNotice = { message: 'share.unlock.timeout', error: true };
        this.presentState();
      }, 40000);
    } catch {
      this.unlockNotice = { message: 'share.unlock.channelLost', error: true };
    } finally {
      this.store.getState().setUnlockPassword('');
      this.presentState();
    }
    return 'sent';
  }

  setTextValue(value: string) {
    this.store.getState().setTextValue(value);
  }

  setUnlockPassword(value: string) {
    this.store.getState().setUnlockPassword(value);
    this.updateUnlockInput();
  }

  sendText(text: string) {
    if (!text || !this.send({ type: 'text', text })) return false;
    this.store.getState().setTextValue('');
    return true;
  }

  sendKey(key: string | undefined) {
    this.send({ type: 'key', key });
  }

  setMenuOpen(open: boolean) {
    this.store.getState().patch({ menuOpen: open });
  }

  setDetailsOpen(open: boolean) {
    this.store.getState().patch({ detailsOpen: open });
    this.lastViewerReport = 0;
    this.scheduleFit();
    void this.stats().catch(() => {});
  }

  onDetailsToggle(open: boolean) {
    if (this.store.getState().detailsOpen === open) return;
    this.setDetailsOpen(open);
  }

  detailsToggle(next = !this.store.getState().detailsOpen) {
    this.store.getState().patch({ menuOpen: false });
    this.closeText();
    this.setDetailsOpen(next);
  }

  onVideoPlaying() {
    if (this.stopped || !this.elements.video?.srcObject || this.recovering) return;
    this.record('playing');
    this.hasPicture = true;
    this.decodeStalledSince = 0;
    this.playError = '';
    this.showRetry = false;
    this.presentState();
  }

  onVideoPause() {
    this.presentState();
  }

  onVideoWaiting() {
    this.presentState();
  }

  onVideoCanPlay() {
    this.presentState();
  }

  onVideoEnded() {
    this.presentState();
  }

  onVideoResize() {
    const video = this.elements.video;
    if (video) this.fitVideo(video.videoWidth, video.videoHeight);
  }

  onVideoPlayRequest() {
    void this.playVideo();
  }

  private coordinates(event: PointerEvent, clamp: boolean) {
    const video = this.elements.video;
    if (!video) return null;
    const rect = video.getBoundingClientRect();
    const width = video.videoWidth || this.dimensions.width;
    const height = video.videoHeight || this.dimensions.height;
    if (!width || !height || !rect.width || !rect.height) return null;
    const scale = Math.min(rect.width / width, rect.height / height);
    const drawnWidth = width * scale;
    const drawnHeight = height * scale;
    const x = (event.clientX - rect.left - (rect.width - drawnWidth) / 2) / drawnWidth;
    const y = (event.clientY - rect.top - (rect.height - drawnHeight) / 2) / drawnHeight;
    if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
    return {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    };
  }

  pointerDown(event: PointerEvent) {
    const video = this.elements.video;
    if (!video || !event.isPrimary || event.button !== 0 || this.pointer || this.store.getState().menuOpen)
      return;
    const point = this.coordinates(event, false);
    if (!point || !this.send({ type: 'touch', action: 'down', ...point })) return;
    event.preventDefault();
    this.pointer = { id: event.pointerId, ...point };
    video.setPointerCapture(event.pointerId);
  }

  pointerMove(event: PointerEvent) {
    if (this.pointer?.id !== event.pointerId) return;
    const point = this.coordinates(event, true);
    if (!point) return;
    this.pointer = { id: event.pointerId, ...point };
    if (!this.moveFrame)
      this.moveFrame = requestAnimationFrame(() => {
        this.moveFrame = 0;
        if (this.pointer) this.send({ type: 'touch', action: 'move', x: this.pointer.x, y: this.pointer.y });
      });
  }

  pointerUp(event: PointerEvent) {
    this.release(event);
  }

  private release(event?: PointerEvent) {
    if (!this.pointer || (event && this.pointer.id !== event.pointerId)) return;
    const point = (event?.type === 'pointerup' ? this.coordinates(event, true) : null) || this.pointer;
    this.pointer = null;
    cancelAnimationFrame(this.moveFrame);
    this.moveFrame = 0;
    this.send({ type: 'touch', action: 'up', x: point.x, y: point.y });
  }

  private syncFullscreen() {
    const active = this.inlineFullscreen || document.fullscreenElement === this.elements.viewer;
    this.store.getState().patch({
      fullscreenActive: active,
      inlineFullscreen: this.inlineFullscreen,
    });
    this.scheduleFit();
  }

  async exitFullscreen() {
    this.inlineFullscreen = false;
    if (
      this.elements.viewer &&
      document.fullscreenElement === this.elements.viewer &&
      document.exitFullscreen
    )
      await document.exitFullscreen().catch(() => {});
    this.syncFullscreen();
  }

  async toggleFullscreen() {
    if (
      this.inlineFullscreen ||
      (this.elements.viewer && document.fullscreenElement === this.elements.viewer)
    ) {
      await this.exitFullscreen();
      return;
    }
    try {
      if (document.fullscreenEnabled && this.elements.viewer?.requestFullscreen) {
        await this.elements.viewer.requestFullscreen();
        if (!this.store.getState().viewerVisible) await this.exitFullscreen();
        return;
      }
    } catch {}
    if (this.store.getState().viewerVisible) {
      this.inlineFullscreen = true;
      this.syncFullscreen();
    }
  }

  private installGlobalListeners() {
    window.addEventListener('resize', this.handleResize);
    window.visualViewport?.addEventListener('resize', this.handleVisualResize);
    window.visualViewport?.addEventListener('scroll', this.handleVisualScroll);
    document.addEventListener('fullscreenchange', this.handleFullscreen);
    document.addEventListener('visibilitychange', this.handleVisibility);
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('hashchange', this.handleHashChange);
  }

  private readonly handleResize = () => this.refit();
  private readonly handleVisualResize = () => {
    this.refit();
    this.positionTextForm();
  };
  private readonly handleVisualScroll = () => this.positionTextForm();
  private readonly handleFullscreen = () => this.syncFullscreen();
  private readonly handleVisibility = () => {
    if (document.hidden) this.release();
    else if (this.pc && this.pc.connectionState !== 'connected') this.recover();
  };
  private readonly handleOnline = () => {
    if (this.pc && this.pc.connectionState !== 'connected') this.recover();
  };
  private readonly handlePageHide = (event: PageTransitionEvent) => {
    this.pageActive = false;
    this.opening?.abort();
    this.opening = null;
    this.invitationKey = null;
    if (!this.stopped) this.stopViewer();
    if (event.persisted)
      window.addEventListener(
        'pageshow',
        () => {
          this.pageActive = true;
          void this.openShare();
        },
        { once: true },
      );
  };
  private readonly handleHashChange = () => {
    if (!this.room) return;
    const key = new URLSearchParams(location.hash.slice(1)).get('key');
    if (!key) return;
    this.invitationKey = key;
    history.replaceState(null, '', location.pathname + location.search);
    this.opening?.abort();
    this.opening = null;
    if (!this.stopped) {
      this.stopViewer();
      const join = this.store.getState().join;
      this.store.getState().patch({ join: { ...join, visible: true } });
    }
    void this.openShare();
  };

  fit() {
    this.fitViewer();
  }

  positionText() {
    this.positionTextForm();
  }
}

export function createController() {
  return new ShareController();
}
