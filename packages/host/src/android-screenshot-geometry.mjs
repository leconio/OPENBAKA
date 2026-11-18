// Android's physical wm size does not rotate with the displayed screenshot.
// Correct only the pinned upstream caption; preserve the original image bytes.
export function correctScreenshotGeometry(result) {
  let changed = false;
  const content = (result.content || []).map((part) => {
    if (part.type !== 'text') return part;
    const text = part.text.replace(
      /Screenshot is (\d+)x(\d+)\. Screen coordinates are (\d+)x(\d+)\. To tap something you see in this screenshot, multiply its x by [\d.]+ and y by [\d.]+\./g,
      (original, shotWidth, shotHeight, screenWidth, screenHeight) => {
        const sw = Number(shotWidth),
          sh = Number(shotHeight),
          w = Number(screenWidth),
          h = Number(screenHeight);
        if (!sw || !sh || !w || !h || sw === sh || w === h || sw > sh === w > h) return original;
        changed = true;
        if (sw === h && sh === w) return `Screenshot is ${sw}x${sh} and its coordinates match the screen.`;
        const ratio = (n) => Number(n.toFixed(3)).toString();
        return `Screenshot is ${sw}x${sh}. Screen coordinates are ${h}x${w}. To tap something you see in this screenshot, multiply its x by ${ratio(h / sw)} and y by ${ratio(w / sh)}.`;
      },
    );
    return text === part.text ? part : { ...part, text };
  });
  return changed ? { ...result, content } : result;
}

export function correctScreenSize(result, orientationResult) {
  const orientation = (orientationResult?.content || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .match(/Current device orientation is (portrait|landscape)\b/i)?.[1]
    ?.toLowerCase();
  return {
    ...result,
    content: (result.content || []).map((part) => {
      if (part.type !== 'text') return part;
      return {
        ...part,
        text: part.text.replace(/Screen size is (\d+)x(\d+) pixels/g, (original, width, height) => {
          const w = Number(width),
            h = Number(height);
          if (!w || !h) return original;
          if (!orientation)
            return `Physical screen size is ${w}x${h} pixels; current input orientation is unavailable. Use a fresh screenshot for tap coordinates.`;
          return w !== h && w > h !== (orientation === 'landscape')
            ? `Screen size is ${h}x${w} pixels`
            : original;
        }),
      };
    }),
  };
}
