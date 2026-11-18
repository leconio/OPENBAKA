// docsSearchData is supplied by the static builder. Search stays in this page;
// no query, clipboard content or reading history is sent to a server.
const zh = document.documentElement.lang.startsWith('zh');
const search = document.querySelector('.docs-search');
const input = document.querySelector('#docs-query');
const results = document.querySelector('#docs-results');
const status = document.querySelector('#docs-search-status');
const navigation = document.querySelector('.docs-nav-links');
const menu = document.querySelector('.docs-navigation');
const mobile = window.matchMedia('(max-width: 900px)');
const syncMenu = () => {
  menu.open = !mobile.matches;
};
syncMenu();
mobile.addEventListener('change', syncMenu);
search.hidden = false;
const normalize = (value) => value.normalize('NFKC').toLocaleLowerCase();
const indexed = docsSearchData.map((doc) => ({
  ...doc,
  key: normalize(`${doc.title} ${doc.description} ${doc.text}`),
}));
input.addEventListener('input', () => {
  const query = normalize(input.value.trim()).slice(0, 120);
  results.replaceChildren();
  results.hidden = !query;
  navigation.hidden = !!query;
  status.textContent = '';
  if (!query) return;
  const words = query.split(/\s+/).slice(0, 12);
  const found = indexed
    .filter((doc) => words.every((word) => doc.key.includes(word)))
    .sort((a, b) => {
      const score = (doc) =>
        words.reduce(
          (total, word) =>
            total +
            (normalize(doc.title).includes(word) ? 5 : 0) +
            (normalize(doc.description).includes(word) ? 2 : 0),
          0,
        );
      return score(b) - score(a);
    });
  status.textContent = found.length
    ? zh
      ? `找到 ${found.length} 篇文档`
      : `${found.length} matching ${found.length === 1 ? 'page' : 'pages'}`
    : zh
      ? '没有找到。试试“模型”“手机”或“下载”。'
      : 'No results. Try “model”, “phone”, or “download”.';
  for (const doc of found.slice(0, 8)) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = doc.url;
    const title = document.createElement('strong');
    title.textContent = doc.title;
    const excerpt = document.createElement('span');
    const matchAt = normalize(doc.text).indexOf(words[0]);
    const start = Math.max(0, matchAt - 28);
    excerpt.textContent = `${start ? '…' : ''}${doc.text.slice(start, start + 130)}${doc.text.length > start + 130 ? '…' : ''}`;
    link.append(title, excerpt);
    item.append(link);
    results.append(item);
  }
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    results.querySelector('a')?.focus();
    event.preventDefault();
  }
  if (event.key === 'Escape') {
    input.value = '';
    input.dispatchEvent(new Event('input'));
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    menu.open = true;
    input.focus();
    input.select();
  }
});
for (const button of document.querySelectorAll('.docs-copy')) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    const initial = button.textContent;
    try {
      await navigator.clipboard.writeText(
        button.parentElement.querySelector('blockquote').textContent.trim(),
      );
      button.textContent = zh ? '已复制' : 'Copied';
    } catch {
      button.textContent = zh ? '请选择文字手动复制' : 'Select the text to copy it';
    }
    setTimeout(() => {
      button.textContent = initial;
    }, 2500);
  });
}
