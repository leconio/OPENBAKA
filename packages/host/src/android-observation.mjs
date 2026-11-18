import { createHash } from 'node:crypto';

export const androidObservationMetadata = Symbol('android-observation-metadata');

const string = (value) => (typeof value === 'string' ? value : '');
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

// Convert the pinned MobileCLI device server's accessibility data. Keep all
// visible text and actionable controls; omit empty decoration/layout nodes.
// Password values never enter a model-facing observation or a fingerprint.
export function normalizeHierarchy(data, { includeLayout = false } = {}) {
  if (!data || !Array.isArray(data.hierarchy) || !data.hierarchy.length) throw Error('read-schema');
  const elements = [];
  let visited = 0;
  const seen = new WeakSet();
  const layout = includeLayout ? { roots: [], nodes: [] } : null;
  const pending = data.hierarchy.map((node, window) => ({ node, window, parent: null })).reverse();
  while (pending.length) {
    const { node, window, parent } = pending.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) throw Error('read-schema');
    seen.add(node);
    visited++;
    const rect = node.rect;
    if (!rect || !['x', 'y', 'width', 'height'].every((key) => finite(rect[key]))) throw Error('read-schema');
    const entry = layout && { rect, parent, window, visible: node.visible !== false };
    if (layout && !parent) layout.roots[window] = entry;
    const password = node.password === true;
    const text = password ? '' : string(node.text);
    const hint = password ? '' : string(node.hint);
    const label = password ? '' : string(node['content-desc']) || hint || string(node['pane-title']);
    const type = string(node.class);
    const range = node.range && finite(node.range.current) ? node.range : null;
    if (
      node.visible !== false &&
      rect.width > 0 &&
      rect.height > 0 &&
      (text ||
        label ||
        node.clickable ||
        node['long-clickable'] ||
        node.editable ||
        node.scrollable ||
        node.checkable ||
        password ||
        range ||
        /WebView|SurfaceView|TextureView/.test(type))
    ) {
      if (layout) layout.nodes.push(entry);
      elements.push({
        type,
        text,
        label: label === text ? '' : label,
        hint,
        identifier: string(node['resource-id']),
        package: string(node.package),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        clickable: node.clickable === true,
        longClickable: node['long-clickable'] === true,
        editable: node.editable === true,
        scrollable: node.scrollable === true,
        focused: node.focused === true,
        selected: node.selected === true,
        checked: node.checked === true,
        checkable: node.checkable === true,
        enabled: node.enabled !== false,
        password,
        ...(range ? { value: String(range.current), range } : {}),
      });
    }
    if (node.children !== undefined && !Array.isArray(node.children)) throw Error('read-schema');
    for (let index = (node.children?.length || 0) - 1; index >= 0; index--)
      pending.push({ node: node.children[index], window, parent: entry });
  }
  return { elements, visited, omitted: visited - elements.length, ...(layout ? { layout } : {}) };
}

export const hierarchyFingerprint = (elements) =>
  createHash('sha256').update(JSON.stringify(elements)).digest('hex');

export function redactRawHierarchy(data) {
  const copy = structuredClone(data);
  const pending = [...copy.hierarchy];
  while (pending.length) {
    const node = pending.pop();
    if (node.password === true) for (const key of ['text', 'hint', 'content-desc']) node[key] = '';
    for (const child of node.children || []) pending.push(child);
  }
  return copy;
}

export function formatObservation(snapshot, format = 'text', include = () => true) {
  const elements = snapshot.elements.flatMap((element, index) =>
    include(element) ? [{ ...element, ref: `${snapshot.prefix}_${index + 1}` }] : [],
  );
  const heading = `[UI snapshot ${snapshot.prefix}, settled=${snapshot.settled}, capturedAt=${snapshot.capturedAt}]`;
  if (format === 'json') {
    const rows = elements.map(({ rect, package: owner, ...element }) => ({
      ...element,
      package: owner,
      coordinates: rect,
    }));
    return `${heading}\nFound these elements on screen: ${JSON.stringify(rows)}`;
  }
  return [
    heading,
    'One element per line: @ref Type text= label= id= at=x,y size=WxH [state]',
    ...elements.map((element) => {
      const parts = [element.ref, element.type.split('.').at(-1) || 'View'];
      for (const key of ['text', 'label', 'value'])
        if (element[key]) parts.push(`${key}=${JSON.stringify(element[key])}`);
      if (element.hint && element.hint !== element.text && element.hint !== element.label)
        parts.push(`hint=${JSON.stringify(element.hint)}`);
      if (element.identifier) parts.push(`id=${JSON.stringify(element.identifier)}`);
      const r = element.rect;
      parts.push(`at=${r.x},${r.y}`, `size=${r.width}x${r.height}`);
      if (finite(element.confidence)) parts.push(`confidence=${Math.round(element.confidence)}`);
      for (const key of [
        'clickable',
        'longClickable',
        'editable',
        'scrollable',
        'focused',
        'selected',
        'checkable',
        'checked',
        'password',
      ])
        if (element[key]) parts.push(key);
      if (!element.enabled) parts.push('disabled');
      return parts.join(' ');
    }),
  ].join('\n');
}

export function validateSelector(selector) {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) throw Error('selector');
  if (Object.keys(selector).some((key) => !['text', 'identifier', 'type', 'exact'].includes(key)))
    throw Error('selector');
  if (!selector.text && !selector.identifier) throw Error('selector');
  for (const key of ['text', 'identifier', 'type'])
    if (selector[key] !== undefined && (typeof selector[key] !== 'string' || !selector[key]))
      throw Error('selector');
  if (selector.exact !== undefined && typeof selector.exact !== 'boolean') throw Error('selector');
  return { ...selector };
}

export function matchingElements(elements, selector, { actionable = false } = {}) {
  const matches = elements.filter((element) => {
    if (!element.enabled) return false;
    if (selector.identifier && element.identifier !== selector.identifier) return false;
    if (selector.type && element.type !== selector.type && element.type.split('.').at(-1) !== selector.type)
      return false;
    if (
      selector.text &&
      ![element.text, element.label, element.hint].some((value) =>
        selector.exact === false ? value?.includes(selector.text) : value === selector.text,
      )
    )
      return false;
    return true;
  });
  // A labelled text child and its clickable parent often describe the same
  // target. Prefer actual interactive controls, never an arbitrary first hit.
  const interactive = matches.filter(
    (element) => element.clickable || element.longClickable || element.editable || element.checkable,
  );
  const candidates = actionable && interactive.length ? interactive : matches;
  const unique = new Map();
  for (const element of candidates) {
    const key = JSON.stringify([element.rect, element.identifier || '', element.package || '', element.type]);
    if (!unique.has(key)) unique.set(key, element);
  }
  return [...unique.values()];
}

// Parse only the documented text/JSON observation formats. This also lets the
// condition executor work with the upstream MCP fallback on unsupported phones.
export function observationElements(result) {
  const text = (result.content || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  const marker = 'Found these elements on screen: ';
  if (text.includes(marker)) {
    const rows = JSON.parse(text.slice(text.indexOf(marker) + marker.length));
    if (!Array.isArray(rows)) throw Error('read-format');
    return rows.map(({ coordinates, ...row }) => {
      const rect = coordinates || row.rect;
      if (!rect || !Object.values(rect).every(finite) || rect.width <= 0 || rect.height <= 0)
        throw Error('read-format');
      return { ...row, enabled: row.enabled !== false, rect };
    });
  }
  return text.split('\n').flatMap((line) => {
    const head = line.match(/^(@\S+)\s+(\S+)/);
    const bounds = line.match(/\bat=(-?[\d.]+),(-?[\d.]+) size=([\d.]+)x([\d.]+)/);
    if (!head || !bounds) return [];
    const values = {};
    for (const match of line.matchAll(/\b(text|label|name|value|hint|id)=("(?:[^"\\]|\\.)*")/g))
      values[match[1]] = JSON.parse(match[2]);
    const rect = { x: +bounds[1], y: +bounds[2], width: +bounds[3], height: +bounds[4] };
    if (!Object.values(rect).every(finite) || rect.width <= 0 || rect.height <= 0) return [];
    // Flags are emitted after the bounds; words inside a UI label are data.
    const flags = line
      .slice(bounds.index + bounds[0].length)
      .trim()
      .split(/\s+/);
    return [
      {
        ref: head[1],
        type: head[2],
        text: values.text || '',
        label: values.label || values.name || '',
        hint: values.hint || '',
        identifier: values.id || '',
        rect,
        clickable: flags.includes('clickable'),
        longClickable: flags.includes('longClickable') || flags.includes('long-clickable'),
        editable: flags.includes('editable'),
        checkable: flags.includes('checkable'),
        password: flags.includes('password'),
        enabled: !flags.includes('disabled'),
        ...elementConfidence(flags),
      },
    ];
  });
}

function elementConfidence(flags) {
  const value = flags.find((flag) => /^confidence=\d+$/.test(flag));
  return value ? { confidence: Number(value.slice('confidence='.length)) } : {};
}
