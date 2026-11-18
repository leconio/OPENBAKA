import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Agent, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { t as tr } from '../../i18n/src/index.mjs';

export function normalizeNetworkProxy(input) {
  if (input === null) return null;
  if (!['http', 'socks5'].includes(input?.type)) throw Error(tr('host.chooseHttpSocks5'));
  const { type, port } = input;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error(tr('host.enterProxyPort'));
  const host = typeof input.host === 'string' ? input.host.trim() : '';
  const literal = host.replace(/^\[(.*)\]$/, '$1');
  try {
    if (isIP(literal) === 6) return { type, host: new URL(`http://[${literal}]`).hostname, port };
    if (!host || host.length > 253 || /[\s\\:/@?#%[\]]/u.test(host)) throw Error();
    const hostname = new URL(`http://${host}`).hostname;
    const labels = hostname.replace(/\.$/, '').split('.');
    if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) throw Error();
    return { type, host: hostname, port };
  } catch {
    throw Error(tr('host.enterValidProxy'));
  }
}

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8);
loopback.addAddress('::1', 'ipv6');
function isLoopback(hostname) {
  const host =
    hostname
      ?.toLowerCase()
      .replace(/^\[(.*)\]$/, '$1')
      .replace(/\.$/, '') || '';
  const family = isIP(host);
  if (family) return loopback.check(host, family === 4 ? 'ipv4' : 'ipv6');
  return host === 'localhost' || host.endsWith('.localhost');
}

function routeHttp(agent, direct, proxy) {
  agent.addRequest = (request, options) => {
    const local = options.socketPath || isLoopback(options.hostname || options.host);
    (local ? direct : proxy).addRequest(request, options);
  };
  return agent;
}

// Install only in the desktop host child. Renderer, OS and phone traffic use their own network.
export function createHostProxy() {
  const direct = new Agent();
  const directHttp = new http.Agent({ keepAlive: true });
  const directHttps = new https.Agent({ keepAlive: true });
  let defaults, active;

  return (config) => {
    const uri = config ? `${config.type}://${config.host}:${config.port}` : '';
    if (uri === (active?.uri || '')) return;
    const previous = active;
    if (config) {
      const fetchProxy = new ProxyAgent({ uri, proxyTunnel: false, connectTimeout: 10000 });
      const proxyEnv = {
        HTTP_PROXY: uri,
        HTTPS_PROXY: uri,
        NO_PROXY: 'localhost,localhost.,.localhost,.localhost.,127.0.0.0-127.255.255.255,::1,[::1]',
      };
      const socks =
        config.type === 'socks5' ? new SocksProxyAgent(uri.replace(/^socks5:/, 'socks5h:')) : null;
      const fetchRoute = direct.compose(
        (dispatch) => (options, handler) =>
          isLoopback(new URL(options.origin).hostname)
            ? dispatch(options, handler)
            : fetchProxy.dispatch(options, handler),
      );
      const httpRoute = socks ? routeHttp(new http.Agent(), directHttp, socks) : new http.Agent({ proxyEnv });
      const httpsRoute = socks
        ? routeHttp(new https.Agent(), directHttps, socks)
        : new https.Agent({ proxyEnv });

      if (!previous) {
        // Initialize Node's fetch defaults before capturing its dispatcher, including env proxy mode.
        new Headers();
        defaults = {
          dispatcher: getGlobalDispatcher(),
          http: http.globalAgent,
          https: https.globalAgent,
          env: Object.entries(process.env).filter(([key]) =>
            /^(?:npm_config_)?(?:(?:https?|wss?|all|no)_)?proxy$/i.test(key),
          ),
        };
        // Keep clients that read proxy environment variables from adding a second proxy hop.
        for (const [key] of defaults.env) delete process.env[key];
      }
      setGlobalDispatcher(fetchRoute);
      http.globalAgent = httpRoute;
      https.globalAgent = httpsRoute;
      active = { uri, fetchProxy };
    } else {
      setGlobalDispatcher(defaults.dispatcher);
      http.globalAgent = defaults.http;
      https.globalAgent = defaults.https;
      for (const [key, value] of defaults.env) process.env[key] = value;
      active = undefined;
    }
    // New connections use the saved route immediately. Let active fetch streams drain.
    previous?.fetchProxy.close().catch(() => {});
  };
}
