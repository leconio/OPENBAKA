// Explicit private-block convention used by Engram's Pi/OpenCode adapters.
// Redact before truncation. Nested and unfinished blocks are conservative:
// their contents must not enter durable memory or a later learning request.
export const hasPrivateBlock = (value) => typeof value === 'string' && /<\/?private\b/i.test(value);

export function redactPrivate(value) {
  if (typeof value !== 'string') return value;
  let output = '',
    cursor = 0,
    depth = 0;
  for (const match of value.matchAll(/<(\/?)private\b[^>]*(?:>|$)/gi)) {
    const end = match.index + match[0].length;
    if (!match[1]) {
      if (depth === 0) output += value.slice(cursor, match.index) + '[REDACTED]';
      depth++;
    } else if (depth > 0) {
      if (--depth === 0) cursor = end;
    } else {
      output += value.slice(cursor, match.index);
      cursor = end;
    }
  }
  return depth === 0 ? output + value.slice(cursor) : output;
}
