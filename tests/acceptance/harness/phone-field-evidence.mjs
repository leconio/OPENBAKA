// Accept only complete title/value pairs from actual persisted Settings UI
// observations. Android exposes the OS patch date both in software information
// and as Security update's Last updated value. Google Play is a different field.
export function phoneFieldEvidence(steps) {
  const found = new Map();
  const date = (value) => {
    const text = value.replace(/^(?:上次更新日期|Last updated|Last update)\s*[:：]\s*/i, '');
    const match = text.match(/^(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})日?$/);
    if (!match) return null;
    const [, year, month, day] = match;
    const normalized = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const parsed = new Date(normalized);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === normalized
      ? normalized
      : null;
  };
  for (const step of steps) {
    if (step.name !== 'mobile_list_elements_on_screen' || step.status !== 'completed') continue;
    const nodes = step.summary.split('\n').flatMap((line) => {
      const match = line.match(/\btext=("(?:\\.|[^"\\])*")/);
      if (!match) return [];
      try {
        return [{ line, text: JSON.parse(match[1]) }];
      } catch {
        return [];
      }
    });
    for (let index = 0; index + 1 < nodes.length; index++) {
      const title = nodes[index],
        value = nodes[index + 1];
      if (!title.line.includes('id="android:id/title"') || !value.line.includes('id="android:id/summary"'))
        continue;
      const field = /^(?:Android 版本|Android version)$/i.test(title.text)
        ? 'androidVersion'
        : /^(?:Android 安全补丁级别|Android security patch level|安全更新|Security update)$/i.test(title.text)
          ? 'securityPatch'
          : null;
      if (!field) continue;
      const actual = field === 'securityPatch' ? date(value.text) : value.text;
      if (!actual) continue;
      found.set(field, {
        field,
        value: actual,
        name: step.name,
        status: step.status,
        lines: [title.line, value.line],
      });
    }
  }
  return [...found.values()];
}
