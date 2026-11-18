export const directTCPPolicy = 'ipv6-ipv4-natmap-tcp';
export const ipv6AttemptMs = 5000;

export function tcpCandidate(raw: string) {
  const fields = raw.trim().replace(/^a=/, '').split(/\s+/);
  if (fields.length < 8 || fields[2].toLowerCase() !== 'tcp' || fields[6] !== 'typ' || fields[7] === 'relay')
    return null;
  const port = Number(fields[5]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const address = fields[4];
  const family =
    address.includes(':') && /^[0-9a-f:]+$/i.test(address)
      ? 'ipv6'
      : /^(\d{1,3}\.){3}\d{1,3}$/.test(address) && address.split('.').every((x) => Number(x) <= 255)
        ? 'ipv4'
        : null;
  const kind = fields[fields.indexOf('tcptype') + 1];
  return { family, kind, address };
}

export function activeTCP(raw: string) {
  if (!raw) return true;
  return tcpCandidate(raw)?.kind === 'active';
}

export function withoutCandidates(sdp: string) {
  return sdp
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('a=candidate:') && line !== 'a=end-of-candidates')
    .join('\r\n');
}

export function remoteDescription(sdp: string) {
  const candidates: RTCIceCandidateInit[] = [];
  const blocks = sdp.split(/(?=^m=)/m);
  let index = 0;
  for (const block of blocks) {
    if (!block.startsWith('m=')) continue;
    const mid = block.match(/^a=mid:(.+)\r?$/m)?.[1].trim() || String(index);
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('a=candidate:'))
        candidates.push({ candidate: line.slice(2), sdpMid: mid, sdpMLineIndex: index });
    }
    index++;
  }
  return { sdp: withoutCandidates(sdp), candidates };
}

// Hold IPv4 until the IPv6 head start ends. A host without usable IPv6 skips
// that wait. Only passive TCP destinations can be given to the browser.
export class OrderedTCPRoutes {
  phase: 'ipv6' | 'ipv4' = 'ipv6';
  sawIPv6 = false;
  complete = false;
  deferred: RTCIceCandidateInit[] = [];
  private seen = new Set<string>();

  receive(candidate: RTCIceCandidateInit): RTCIceCandidateInit[] {
    if (typeof candidate.candidate !== 'string') return [];
    if (!candidate.candidate) {
      this.complete = true;
      return this.phase === 'ipv6' && !this.sawIPv6
        ? this.fallback()
        : this.phase === 'ipv4'
          ? [candidate]
          : [];
    }
    const parsed = tcpCandidate(candidate.candidate);
    if (!parsed?.family || parsed.kind !== 'passive') return [];
    const key = candidate.candidate + ':' + candidate.sdpMid;
    if (this.seen.has(key) || this.seen.size >= 128) return [];
    this.seen.add(key);
    if (parsed.family === 'ipv6') {
      this.sawIPv6 = true;
      return [candidate];
    }
    if (this.phase === 'ipv4') return [candidate];
    this.deferred.push(candidate);
    return [];
  }

  fallback(): RTCIceCandidateInit[] {
    if (this.phase === 'ipv4') return [];
    this.phase = 'ipv4';
    const candidates = this.deferred.splice(0);
    if (this.complete) candidates.push({ candidate: '' });
    return candidates;
  }
}
