import { XMLParser } from 'fast-xml-parser';
import { createHash } from 'node:crypto';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', processEntities: false });
const profiles = {
  'com.samsung.android.biometrics.app.setting': {
    chooser: ['button_use_credential'],
    confirm: ['button_continue'],
  },
  'com.android.settings': {
    chooser: [],
    confirm: ['next_button', 'button1', 'nextButton'],
    activity: /Confirm(?:DeviceCredential|LockPassword|LockPattern)/i,
  },
};
export const deviceCredentialPackages = Object.freeze(Object.keys(profiles));
const bounds = (value) => {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value || '');
  if (!match) return null;
  const [x1, y1, x2, y2] = match.slice(1).map(Number);
  return x2 > x1 && y2 > y1 ? { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) } : null;
};

// Only an actual focused OS window can request the saved device credential.
// An app login/password-change field never receives the phone's lock secret.
export function parseDeviceCredentialPrompt(source, windowDump, trustedUids = {}) {
  const focus = /mCurrentFocus=Window\{([a-f\d]+)\s+u(\d+)\s+([^}]+)\}/i.exec(windowDump || '');
  if (!focus) return null;
  // Window titles are caller-controlled and can be "BiometricPrompt" rather
  // than a component. Bind the focused token to WindowManager's real owner UID,
  // verified separately against PackageManager's installed system packages.
  const windows = [...windowDump.matchAll(/^\s*Window #\d+ Window\{([a-f\d]+)\s+u(\d+)\s+[^}]+\}:.*$/gim)];
  const index = windows.findIndex((window) => window[1] === focus[1] && window[2] === focus[2]);
  if (index < 0) return null;
  const block = windowDump.slice(windows[index].index, windows[index + 1]?.index);
  const uidText = /\bmOwnerUid=(\d+)\b/.exec(block)?.[1];
  if (!uidText) return null;
  const ownerUid = Number(uidText);
  const windowPackage = /\bmOwnerUid=\d+[^\n]*\bpackage=(\S+)/.exec(block)?.[1];
  if (!profiles[windowPackage] || trustedUids[windowPackage] !== ownerUid) return null;
  const match = typeof source === 'string' && source.match(/<hierarchy\b[^>]*>[\s\S]*?<\/hierarchy>/);
  if (!Array.isArray(source) && !match) return null;
  const pending = Array.isArray(source)
      ? source.map((element) => ({
          package: element.package,
          class: element.type,
          editable: element.editable === true,
          password: String(element.password === true),
          focused: String(element.focused === true),
          enabled: String(element.enabled !== false),
          'resource-id': element.identifier || '',
          text: element.password ? '' : element.text || '',
          bounds: element.rect
            ? `[${element.rect.x},${element.rect.y}][${element.rect.x + element.rect.width},${element.rect.y + element.rect.height}]`
            : '',
        }))
      : [parser.parse(match[0]).hierarchy?.node],
    nodes = [];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) pending.push(...node);
    else if (node && typeof node === 'object') {
      if (
        node.package === windowPackage &&
        trustedUids[node.package] === ownerUid &&
        node.enabled !== 'false' &&
        node['visible-to-user'] !== 'false'
      ) {
        const owner = node.package;
        const point = bounds(node.bounds),
          id = String(node['resource-id'] || '');
        if (point)
          nodes.push({ node, id: id.startsWith(owner + ':id/') ? id.slice(owner.length + 4) : id, point });
      }
      pending.push(node.node);
    }
  }
  const candidates = deviceCredentialPackages.flatMap((owner) => {
    const profile = profiles[owner];
    const ownNodes = nodes.filter(({ node }) => node.package === owner);
    if (!ownNodes.length) return [];
    const app = /mFocusedApp=ActivityRecord\{[^}]*\s([^\s}]+\/[^\s}]+)\s/.exec(windowDump)?.[1];
    const component = focus[3].startsWith(owner + '/')
      ? focus[3]
      : app?.startsWith(owner + '/')
        ? app
        : owner + '/' + focus[3];
    if (
      (profile.activity && !profile.activity.test(component)) ||
      /Choose|WorkProfile|WorkChallenge|Setup/i.test(component)
    )
      return [];
    const result = credentialCandidate(ownNodes, profile);
    return result ? [{ owner, component, ...result }] : [];
  });
  if (candidates.length !== 1) return null;
  const { owner, component, field, chooser, confirm, rejected } = candidates[0];
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        focus[1],
        focus[2],
        ownerUid,
        owner,
        component,
        field ? ['password', field.id, field.point] : ['chooser', chooser.id],
      ]),
    )
    .digest('hex');
  return {
    owner,
    ownerUid,
    component,
    focusSignature: focus[0],
    windowToken: focus[1],
    userId: Number(focus[2]),
    fingerprint,
    kind: field ? 'entry' : 'chooser',
    field: field ? { ...field.point, focused: field.node.focused === 'true' } : null,
    chooser: chooser?.point || null,
    confirm,
    rejected,
  };
}

function credentialCandidate(nodes, profile) {
  const publicText = nodes
    .filter(({ node }) => node.password !== 'true')
    .map(({ node }) => node.text || '')
    .join('\n');
  if (/新(?:的)?(?:数字密码|密码|PIN)|new\s+(?:PIN|password)/i.test(publicText)) return null;
  // Password identity comes from Android's node property (isPassword), not a
  // caption, regex or OEM resource-id. Resource IDs only locate optional
  // chooser/submit buttons; editable password fields work across their names.
  const fields = nodes.filter(
    ({ node }) =>
      node.password === 'true' && (node.editable === true || String(node.class || '').endsWith('EditText')),
  );
  const choosers = nodes.filter(({ id }) => profile.chooser.includes(id));
  const field = fields.length === 1 ? fields[0] : null;
  const chooser = !field && choosers.length === 1 ? choosers[0] : null;
  if (!field && !chooser) return null;
  const confirms = nodes.filter(({ id }) => profile.confirm.includes(id));
  return {
    field,
    chooser,
    confirm: confirms.length === 1 ? confirms[0].point : null,
    rejected: /不正确|密码错误|PIN.{0,8}错误|incorrect|wrong\s+(?:PIN|password)/i.test(publicText),
  };
}
