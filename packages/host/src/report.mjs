const metadata = (screen) =>
  screen ? { serial: screen.serial, capturedAt: screen.capturedAt, mimeType: screen.mimeType } : null;
export function taskWithoutImages(task) {
  const { screenshots, contextScreen, updates, ...value } = task;
  return {
    ...value,
    contextScreen: metadata(contextScreen),
    updates: (updates || []).map(({ contextScreen, ...update }) => ({
      ...update,
      contextScreen: metadata(contextScreen),
    })),
  };
}
export function taskImages(task) {
  const ext = (s) => (s.mimeType === 'image/jpeg' ? 'jpg' : s.mimeType === 'image/webp' ? 'webp' : 'png');
  return [
    ...(task.contextScreen ? [{ name: `input.${ext(task.contextScreen)}`, screen: task.contextScreen }] : []),
    ...(task.updates || [])
      .filter((u) => u.contextScreen)
      .map((u, i) => ({ name: `update-${i + 1}.${ext(u.contextScreen)}`, screen: u.contextScreen })),
    ...(task.screenshots || []).map((s, i) => ({ name: `${i + 1}.${ext(s)}`, screen: s })),
  ];
}
