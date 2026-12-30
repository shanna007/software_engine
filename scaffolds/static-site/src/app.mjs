/** 页面计数交互（可在浏览器或测试中调用）。 */
export function nextLabel(count) {
  return '点击计数：' + count;
}
export function mount(doc) {
  const button = doc.getElementById('counter');
  let count = 0;
  button.addEventListener('click', () => { count += 1; button.textContent = nextLabel(count); });
  return {getCount: () => count};
}
