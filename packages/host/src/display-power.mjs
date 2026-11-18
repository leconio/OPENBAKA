// SurfaceFlinger enum spelling varies by Android build (OFF, Off, off).
// Keep the physical primary display separate from virtual/external displays.
export function primaryDisplayPower(dump) {
  const primaryId = dump.match(/^[ \t]*Display (\d+) \(HWC display 0\)/m)?.[1];
  const header = /^[ \t]*(?:Display \d+\b|Virtual Display\b)/im;
  if (!header.test(dump)) return dump.match(/\bpowerMode=(\w+)\b/)?.[1]?.toUpperCase();
  const blocks = dump.split(/(?=^[ \t]*(?:Display \d+\b|Virtual Display\b))/im);
  const display = blocks.find((block) => {
    const id = block.match(/^[ \t]*Display (\d+)[ \t]*\r?\n/)?.[1];
    return id && (!primaryId || id === primaryId);
  });
  return display?.match(/\bpowerMode=(\w+)\b/)?.[1]?.toUpperCase();
}
