import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const publicIPv6 = new BlockList();
publicIPv6.addSubnet('2000::', 3, 'ipv6');

export const linkNetworkMethods = {
  async checkBroker(config) {
    try {
      const response = await this.fetchImpl(config.broker + '/api/health', {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return 'unreachable';
      const health = await response.json();
      if (health.protocolVersion !== 2 || health.transport !== 'direct-only') return 'incompatible';
      if (config.temporaryRooms && health.temporaryRooms !== true) return 'unsupported';
      if (health.invitationPolicy !== 'first-video-ip') return 'incompatible';
      return 'available';
    } catch {
      return 'unreachable';
    }
  },

  async readFirewall(binary, mode = 'Check') {
    if (process.platform !== 'win32') return 'unsupported';
    if (!binary) return 'unknown';
    const powershell = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    );
    const script = fileURLToPath(new URL('./firewall.ps1', import.meta.url));
    try {
      const { stdout } = await exec(
        powershell,
        ['-NoProfile', '-NonInteractive', '-File', script, '-Mode', mode, '-Program', binary],
        { windowsHide: true, timeout: mode === 'Check' ? 5000 : 120000, maxBuffer: 4096 },
      );
      const value = stdout.trim();
      return ['allowed', 'required', 'blocked', 'policy', 'off', 'canceled'].includes(value)
        ? value
        : 'unknown';
    } catch {
      return 'unknown';
    }
  },

  async allowFirewall() {
    if (this.authorizingFirewall) return this.authorizingFirewall;
    this.authorizingFirewall = (async () => {
      if (this.host.state.settings.mirrorLinksEnabled === false) return this.checkNetwork();
      const config = await this.configuration().catch(() => null);
      const { binary } = await this.components(config || {});
      const result = await this.readFirewall(binary, 'Request');
      return this.checkNetwork({
        permissionCanceled: result === 'canceled',
        permissionFailed: result === 'unknown',
      });
    })().finally(() => {
      this.authorizingFirewall = null;
    });
    return this.authorizingFirewall;
  },

  async sessionNetwork() {
    const current = this.current;
    if (!current) return null;
    try {
      const { share } = await this.api('/api/state?view=share');
      if (this.current !== current || !share) return null;
      const connection = ['new', 'connecting', 'connected', 'disconnected', 'failed'].includes(
        share.connectionState,
      )
        ? share.connectionState
        : 'waiting';
      const selectedPath = ['ipv6', 'ipv4-natmap'].includes(share.selectedPath) ? share.selectedPath : null;
      const mapping = share.mappings?.find((item) => item.source === 'natmap-tcp')?.state;
      return {
        connection,
        selectedPath: connection === 'connected' ? selectedPath : null,
        ipv4: ['checking', 'mapped', 'unstable', 'unavailable'].includes(mapping) ? mapping : 'unchecked',
      };
    } catch {
      return null;
    }
  },

  async checkNetwork({ permissionCanceled = false, permissionFailed = false } = {}) {
    const generation = (this.statusGeneration || 0) + 1;
    this.statusGeneration = generation;
    const { readiness, config, binary } = await this.configurationStatus();
    const [service, firewall, session] = await Promise.all([
      config && readiness.components ? this.checkBroker(config) : 'unchecked',
      this.readFirewall(binary),
      this.sessionNetwork(),
    ]);
    if (generation !== this.statusGeneration) return this.readiness;
    const ipv6 = Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some(({ address }) => isIP(address) === 6 && publicIPv6.check(address, 'ipv6')),
    );
    this.readiness = {
      ...readiness,
      ready: service === 'available',
      service,
      firewall,
      ipv6,
      session,
      permissionCanceled,
      permissionFailed,
      checkedAt: Date.now(),
    };
    this.host.changed();
    return this.readiness;
  },
};
