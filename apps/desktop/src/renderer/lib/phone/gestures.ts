export interface Point {
  x: number;
  y: number;
}
export function screenPoint(
  x: number,
  y: number,
  rect: { left: number; top: number; width: number; height: number },
  width: number,
  height: number,
): Point {
  if (rect.width <= 0 || rect.height <= 0 || width <= 0 || height <= 0) throw new Error('画面尺寸无效');
  return {
    x: Math.round(Math.max(0, Math.min(width - 1, ((x - rect.left) / rect.width) * width))),
    y: Math.round(Math.max(0, Math.min(height - 1, ((y - rect.top) / rect.height) * height))),
  };
}
export function dragGesture(start: Point, end: Point, duration: number, threshold = 18) {
  const dx = end.x - start.x,
    dy = end.y - start.y,
    distance = Math.hypot(dx, dy);
  if (distance >= threshold)
    return {
      name: 'mobile_swipe_on_screen',
      arguments: {
        direction: Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up',
        x: start.x,
        y: start.y,
        distance: Math.max(1, Math.round(distance)),
      },
    };
  if (duration >= 550)
    return {
      name: 'mobile_long_press_on_screen_at_coordinates',
      arguments: { ...end, duration: Math.min(10000, Math.round(duration)) },
    };
  return { name: 'mobile_click_on_screen_at_coordinates', arguments: end };
}
export function wheelGesture(dx: number, dy: number, point: Point, scale = 1) {
  const horizontal = Math.abs(dx) > Math.abs(dy),
    delta = horizontal ? dx : dy;
  if (!Number.isFinite(delta) || delta === 0) return null;
  return {
    name: 'mobile_swipe_on_screen',
    arguments: {
      ...point,
      direction: horizontal ? (delta > 0 ? 'left' : 'right') : delta > 0 ? 'up' : 'down',
      distance: Math.round(Math.max(80, Math.min(1000, Math.abs(delta) * scale))),
    },
  };
}
