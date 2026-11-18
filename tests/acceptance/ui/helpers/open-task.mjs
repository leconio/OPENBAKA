export async function openTask(page, id) {
  const recent = page.locator(`[data-testid="open"][data-id="${id}"]`).first();
  if ((await recent.count()) && (await recent.isVisible())) return recent.click();
  const row = page.locator(`[data-testid="activity:open"][data-id="${id}"]`).first();
  if (!(await row.isVisible())) await page.getByTestId('nav:activity').click();
  await row.waitFor();
  return row.click();
}
