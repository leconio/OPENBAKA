import { WebSocket } from 'ws';

const mediaTypes = ['offer', 'answer', 'ice', 'restart', 'bye'];
const relay = /\btyp\s+relay\b/i;
const stages = ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'];

function viewerStatus(status) {
  const number = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(1e15, value)) : null);
  const candidate = (value) =>
    value && ['host', 'srflx', 'prflx', 'relay'].includes(value.type)
      ? {
          type: value.type,
          protocol: ['udp', 'tcp'].includes(value.protocol) ? value.protocol : null,
          address:
            typeof value.address === 'string' && /^[A-Za-z0-9:.%_-]{1,255}$/.test(value.address)
              ? value.address
              : null,
          port: number(value.port),
        }
      : null;
  const safe = {
    at: Date.now(),
    platform: ['iOS', 'Android', 'desktop', 'unknown'].includes(status.platform)
      ? status.platform
      : 'unknown',
    pc: stages.includes(status.pc) ? status.pc : null,
    ice: ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'].includes(
      status.ice,
    )
      ? status.ice
      : null,
    gathering: ['new', 'gathering', 'complete'].includes(status.gathering) ? status.gathering : null,
    transportPolicy: status.transportPolicy === 'ipv6-ipv4-natmap-tcp' ? status.transportPolicy : null,
    routePhase: ['ipv6', 'ipv4'].includes(status.routePhase) ? status.routePhase : null,
    selectedPath: ['ipv6', 'ipv4-natmap'].includes(status.selectedPath) ? status.selectedPath : null,
    paused: status.paused === true,
    playError: typeof status.playError === 'string' ? status.playError.slice(0, 100) : '',
    localCandidates: Array.isArray(status.localCandidates)
      ? status.localCandidates.slice(0, 12).map(candidate).filter(Boolean)
      : [],
    remoteCandidates: Array.isArray(status.remoteCandidates)
      ? status.remoteCandidates.slice(0, 12).map(candidate).filter(Boolean)
      : [],
  };
  for (const key of [
    'signalState',
    'signalCloseCode',
    'ipv6Candidates',
    'deferredIPv4',
    'requestsSent',
    'responsesReceived',
    'videoReady',
    'framesDecoded',
    'framesReceived',
    'bytesReceived',
    'packetsLost',
  ])
    safe[key] = number(status[key]);
  return safe;
}

export function createSignals(rooms) {
  const live = new Map();
  const send = (peer, message) => {
    if (peer?.ws.readyState !== WebSocket.OPEN) return;
    if (peer.ws.bufferedAmount > 256 * 1024) return peer.ws.terminate();
    peer.ws.send(JSON.stringify(message));
  };
  const note = (room, event, role, code) => {
    room.events.push({ at: Date.now(), event, role, code });
    if (room.events.length > 48) room.events.shift();
  };
  function attach(ws, ticket) {
    const { room: id, role, nonce, exp } = ticket;
    const room = live.get(id) || { exp, events: [], host: null, guest: null, viewer: null };
    const other = role === 'host' ? 'guest' : 'host';
    const previous = room[role];
    const now = Date.now();
    if (
      previous?.ws.readyState === WebSocket.OPEN &&
      previous.nonce !== nonce &&
      now - previous.lastSeen < 65000
    ) {
      note(room, 'duplicate-role', role, 4409);
      return ws.close(4409, '已有访客正在使用');
    }
    const peer = { ws, role, nonce, lastSeen: now, window: now, count: 0 };
    room[role] = peer;
    live.set(id, room);
    if (previous) {
      previous.ws.close(role === 'guest' ? 4411 : 1000, '会话在另一页面打开');
      note(room, 'replace-socket', role);
    }
    ws.on('close', (code) => {
      if (room[role] !== peer) return;
      room[role] = null;
      note(room, 'close', role, code);
      send(room[other], { type: 'peer-left' });
    });
    ws.on('message', (message, binary) => {
      if (room[role] !== peer || ws.readyState !== WebSocket.OPEN) return;
      const row = rooms.active(id);
      if (!row) return end(id);
      if (role === 'guest' && row.guest && row.guest !== nonce) return ws.close(4410, '链接已绑定到其他网络');
      function reject(code, event, reason) {
        note(room, event, role, code);
        ws.close(code, reason);
      }
      if (binary || message.length > 70000) return reject(1009, 'oversized', '信令过大');
      const now = Date.now();
      if (now - peer.window >= 1000) {
        peer.window = now;
        peer.count = 0;
      }
      if (++peer.count > 120) return reject(1008, 'rate-limit', '信令过于频繁');
      peer.lastSeen = now;
      let data;
      try {
        data = JSON.parse(message.toString());
      } catch {
        return reject(1003, 'invalid-json', '信令格式无效');
      }
      if (data?.type === 'ping') return send(peer, { type: 'pong' });
      if (data?.type === 'viewer-status') {
        if (role !== 'guest' || !data.status || typeof data.status !== 'object' || message.length > 6000)
          return reject(1008, 'invalid-diagnostics', '诊断格式无效');
        room.viewer = viewerStatus(data.status);
        return send(room.host, { type: 'viewer-status', status: room.viewer });
      }
      const type = data?.type;
      if (
        !mediaTypes.includes(type) ||
        (type === 'offer' && role !== 'guest') ||
        (type === 'answer' && role !== 'host')
      )
        return reject(1008, 'protocol-reject', '仅允许连接协商');
      if ((type === 'offer' || type === 'answer') && (typeof data.sdp !== 'string' || relay.test(data.sdp)))
        return reject(1008, 'sdp-reject', '不允许中转候选');
      if (
        type === 'ice' &&
        (typeof data.candidate?.candidate !== 'string' || relay.test(data.candidate.candidate))
      )
        return reject(1008, 'candidate-reject', '不允许中转候选');
      const generation =
        typeof data.generation === 'string' && /^[A-Za-z0-9_-]{8,48}$/.test(data.generation)
          ? data.generation
          : undefined;
      if (data.generation && !generation) return reject(1008, 'generation-reject', '连接序号无效');
      const target = room[other];
      if (type === 'offer') {
        if (target?.ws.readyState === WebSocket.OPEN && rooms.offer(id, nonce))
          return send(target, { type, generation, sdp: data.sdp, guestNonce: nonce });
        return;
      }
      if (type === 'ice') return send(target, { type, generation, candidate: data.candidate });
      if (type === 'answer') {
        const answer = { type, generation, sdp: data.sdp };
        const plan = data.tcpPlan;
        if (
          plan?.name === 'ipv6-ipv4-natmap-tcp' &&
          typeof plan.ipv6Available === 'boolean' &&
          typeof plan.ipv4Mapped === 'boolean'
        )
          answer.tcpPlan = {
            name: plan.name,
            ipv6Available: plan.ipv6Available,
            ipv4Mapped: plan.ipv4Mapped,
            ipv4Unstable: plan.ipv4Unstable === true,
          };
        return send(target, answer);
      }
      send(target, { type });
    });
    send(peer, { type: 'ready', role, peer: room[other]?.ws.readyState === WebSocket.OPEN });
    send(room[other], { type: 'peer-joined', role });
    note(room, 'open', role);
  }

  function end(id) {
    const room = live.get(id);
    if (!room) return;
    live.delete(id);
    for (const peer of [room.host, room.guest]) {
      send(peer, { type: 'ended' });
      peer?.ws.close(4001, '分享已结束');
    }
    room.host = room.guest = null;
  }

  return {
    attach,
    end,
    bound(id, nonce) {
      const guest = live.get(id)?.guest;
      if (guest && guest.nonce !== nonce) guest.ws.close(4410, '链接已绑定到其他网络');
    },
    sweep() {
      const now = Date.now();
      for (const [id, room] of live) {
        if (room.exp <= now) end(id);
        else
          for (const peer of [room.host, room.guest])
            if (peer && now - peer.lastSeen > 65000) peer.ws.terminate();
      }
    },
    diagnostics(id) {
      const room = live.get(id);
      return {
        viewer: room?.viewer || null,
        events: room?.events || [],
        sockets: [room?.host, room?.guest]
          .filter(Boolean)
          .map(({ role, lastSeen }) => ({ role, lastSeen, expiresAt: room.exp })),
      };
    },
  };
}
