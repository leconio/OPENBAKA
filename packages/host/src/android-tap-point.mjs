const intersect = (a, b) => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
const box = ({ x, y, width, height }) => ({ left: x, top: y, right: x + width, bottom: y + height });
const hasPixels = (b) => b.right > b.left && b.bottom > b.top;
const center = (low, high) => Math.min(high - 1, Math.round((low + high) / 2));
const outside = ({ x, y }, b) => Math.max(b.left - x, x - b.right + 1, b.top - y, y - b.bottom + 1);
const actionable = (element) =>
  element.clickable || element.longClickable || element.editable || element.checkable;
const contains = (outer, inner) =>
  inner.left >= outer.left &&
  inner.top >= outer.top &&
  inner.right <= outer.right &&
  inner.bottom <= outer.bottom;
const equal = (a, b) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

function ancestorOf(a, b) {
  for (let parent = b.parent; parent; parent = parent.parent) if (a === parent) return true;
  return false;
}

// Screen coordinates are pixels. Keep the selection inside the actual target,
// its ancestors and the current display, then rank points by their clearance.
export function androidTapPoint(observation, index, display, { vary = false, random = Math.random } = {}) {
  const { elements, layout } = observation;
  const element = elements[index];
  const node = layout.nodes[index];
  const target = box(element.rect);
  let visible = intersect(target, {
    left: 0,
    top: 0,
    right: display.width,
    bottom: display.height,
  });
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.visible === false) return null;
    if (parent.rect.width > 0 && parent.rect.height > 0) visible = intersect(visible, box(parent.rect));
  }
  if (!hasPixels(visible)) return null;

  let middle = { x: center(visible.left, visible.right), y: center(visible.top, visible.bottom) };
  const short = Math.min(visible.right - visible.left, visible.bottom - visible.top);
  const dpScale = display.density / 160;
  const clearance = Number.isFinite(dpScale) ? Math.max(1, Math.round(4 * dpScale)) : 1;
  const nearby = {
    left: visible.left - clearance,
    top: visible.top - clearance,
    right: visible.right + clearance,
    bottom: visible.bottom + clearance,
  };
  const obstacles = layout.roots
    .slice(0, node.window)
    .filter((other) => other.visible !== false)
    .map((other) => box(other.rect));
  if (element.package !== 'com.android.systemui') obstacles.push(...(display.insets || []));
  const semantic = [];
  for (const [i, other] of elements.entries()) {
    const otherNode = layout.nodes[i];
    if (i === index || otherNode.window !== node.window || ancestorOf(otherNode, node)) continue;
    const bounds = box(other.rect);
    if (!hasPixels(intersect(bounds, nearby))) continue;
    const descendant = ancestorOf(node, otherNode);
    if (actionable(other)) {
      if (!descendant || !equal(bounds, target)) obstacles.push(bounds);
    } else if (descendant && (other.text || other.label) && contains(visible, bounds)) semantic.push(bounds);
  }
  const adjacent = obstacles.filter((bounds) => hasPixels(intersect(bounds, nearby)));

  if (short < 32 * dpScale && adjacent.every((bounds) => outside(middle, bounds) >= 1)) return middle;
  if (!adjacent.length) {
    if (!vary || !Number.isFinite(dpScale) || short < 32 * dpScale || !actionable(element)) return middle;
    if (short >= 48 * dpScale && semantic.length === 1) {
      const label = semantic[0];
      const centerOfLabel = { x: center(label.left, label.right), y: center(label.top, label.bottom) };
      middle = centerOfLabel;
    }
    const radius = Math.min(6 * dpScale, short * 0.12);
    const offset = () => Math.round((random() - random()) * radius);
    return {
      x: Math.min(visible.right - clearance, Math.max(visible.left + clearance, middle.x + offset())),
      y: Math.min(visible.bottom - clearance, Math.max(visible.top + clearance, middle.y + offset())),
    };
  }

  const axis = (low, high, middlePoint) =>
    Array.from(
      new Set([
        middlePoint,
        ...Array.from({ length: 9 }, (_, i) => Math.floor(low + ((high - low) * (i + 0.5)) / 9)),
      ]),
    );
  let best = null;
  let bestClearance = 0;
  let bestDistance = Infinity;
  const minClearance = Math.max(1, Math.min(clearance, Math.floor(short / 4)));
  for (const x of axis(visible.left, visible.right, middle.x)) {
    for (const y of axis(visible.top, visible.bottom, middle.y)) {
      const point = { x, y };
      let room = Math.min(x - visible.left + 1, visible.right - x, y - visible.top + 1, visible.bottom - y);
      for (const obstacle of adjacent) room = Math.min(room, outside(point, obstacle));
      if (room < minClearance) continue;
      const distance = Math.hypot(x - middle.x, y - middle.y);
      if (room > bestClearance || (room === bestClearance && distance < bestDistance)) {
        best = point;
        bestClearance = room;
        bestDistance = distance;
      }
    }
  }
  return best;
}
