import path from 'node:path';
import { packageFile } from './dependencies.mjs';

const systemVariables = [
  'SystemRoot',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USER',
  'USERNAME',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
];

// Children use the same Node as their Host and only explicitly supplied app
// configuration. Shell startup files, npm settings and ambient NODE_*/DSH_*
// values must not choose a different runtime or inject startup code.
export function nodeRuntimeEnvironment({
  parent = process.env,
  home,
  directories = [],
  extra = {},
  inheritPath = false,
} = {}) {
  const env = {};
  for (const key of systemVariables) if (parent[key]) env[key] = parent[key];
  const systemRoot = parent.SystemRoot || parent.WINDIR;
  const executableDirectories = [path.dirname(process.execPath), ...directories];
  if (process.platform === 'win32' && systemRoot) {
    executableDirectories.push(path.join(systemRoot, 'System32'), systemRoot);
    env.ComSpec = path.join(systemRoot, 'System32', 'cmd.exe');
  }
  if (inheritPath && parent.PATH) executableDirectories.push(...parent.PATH.split(path.delimiter));
  env.PATH = [...new Set(executableDirectories.filter(Boolean))].join(path.delimiter);
  if (home) {
    env.HOME = home;
    env.USERPROFILE = home;
  }
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return { ...env, ...extra };
}

export function hostRuntimeEnvironment(parent = process.env) {
  const explicit = {};
  for (const key of [
    'KAKA_ADB_PATH',
    'KAKA_SCRCPY_PATH',
    'KAKA_P2P_BINARY',
    'KAKA_P2P_CONFIG',
    'SCRCPY_SERVER_PATH',
    'KAKA_PHONE_FAST_READ',
    'KAKA_PHONE_TOUCH_PACING',
    'KAKA_RUNTIME_PREWARM',
    'ADB_SERVER_SOCKET',
    'ANDROID_ADB_SERVER_PORT',
    'ANDROID_ADB_SERVER_ADDRESS',
    'ADB_SERVER_PORT',
    'ADB_VENDOR_KEYS',
    'ANDROID_USER_HOME',
    'ANDROID_HOME',
    'ANDROID_SDK_ROOT',
    'JAVA_HOME',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
  ])
    if (parent[key]) explicit[key] = parent[key];
  // Explicit Android/Java/network configuration remains available to optional
  // host features. DSH and MCP get their narrower environments separately.
  return nodeRuntimeEnvironment({ parent, inheritPath: true, extra: explicit });
}

export function desktopNodePath({ packaged, executable = process.execPath, parent = process.env }) {
  return packaged ? executable : parent.KAKA_NODE || parent.npm_node_execpath || 'node';
}

export function dshDependenciesPatch(base) {
  const disabled = new Set([
    'agent-instructions',
    'skill-filesystem',
    'session-title-llm',
    'session-telemetry-otel',
    'bash-sandbox',
    'pwsh-sandbox',
    'plugin-manager',
    'config-editor',
    'hmr',
    'skill-office',
    'workspace-dependencies',
  ]);
  for (const match of base.matchAll(/- id:\s*([^\s]+)\s*\n\s*name:\s*'([^']+)'/g))
    if (
      match[2].startsWith('@deepseek-ai/dsh-tool-') &&
      !match[2].startsWith('@deepseek-ai/dsh-tool-executor-')
    )
      disabled.add(match[1]);
  return [...disabled].map((id) => ({ id, disabled: true }));
}

export function bundledMobilecliPath() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const name = `mobilecli-${platform}-${architecture}`;
  return packageFile(`@mobilenext/${name}`, name + (process.platform === 'win32' ? '.exe' : ''));
}

export function mobileRuntimeEnvironment({ adbPath, cliHome, androidIdleMs, parent = process.env }) {
  const connection = {};
  // Reuse the already authorized ADB endpoint and key location. Isolating the
  // Node environment must never silently select a different phone server.
  for (const key of [
    'ADB_SERVER_SOCKET',
    'ANDROID_ADB_SERVER_PORT',
    'ANDROID_ADB_SERVER_ADDRESS',
    'ADB_SERVER_PORT',
    'ADB_VENDOR_KEYS',
    'ANDROID_USER_HOME',
  ])
    if (parent[key]) connection[key] = parent[key];
  return nodeRuntimeEnvironment({
    parent,
    directories: path.isAbsolute(adbPath) ? [path.dirname(adbPath)] : [],
    inheritPath: !path.isAbsolute(adbPath),
    extra: {
      ...connection,
      ANDROID_HOME: path.dirname(path.dirname(adbPath)),
      MOBILECLI_HOME: cliHome,
      MOBILECLI_PATH: bundledMobilecliPath(),
      MOBILEMCP_DISABLE_TELEMETRY: '1',
      ...(androidIdleMs ? { MOBILECLI_DEVICE_SERVER_IDLE_TIMEOUT: `${androidIdleMs}ms` } : {}),
    },
  });
}
