'use strict';

const deck = Array.from(document.querySelectorAll('.deck button'));
const caption = document.getElementById('caption');
let front = 0;

function show(index) {
  front = (index + deck.length) % deck.length;
  deck.forEach((card, i) => {
    card.className = ['front', 'right', 'left'][(i - front + deck.length) % deck.length];
    card.setAttribute('aria-pressed', String(i === front));
  });
  caption.textContent = deck[front].querySelector('img').alt;
}
deck.forEach((card, index) => card.addEventListener('click', () => show(index)));
document.getElementById('prev').addEventListener('click', () => show(front - 1));
document.getElementById('next').addEventListener('click', () => show(front + 1));

async function copy(command) {
  try {
    await navigator.clipboard.writeText(command.textContent);
    return true;
  } catch {
    // Some embedded browsers restrict Clipboard API access. Preserve a
    // readable selection if neither clipboard method is available.
    try {
      const range = document.createRange();
      range.selectNodeContents(command);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if (document.execCommand('copy')) {
        selection.removeAllRanges();
        return true;
      }
    } catch { /* Manual copy remains available. */ }
    command.scrollIntoView({block: 'center'});
    return false;
  }
}

const feedback = document.getElementById('feedback');
let timer;
document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const command = document.getElementById(button.dataset.copy);
    const ok = await copy(command);
    clearTimeout(timer);
    feedback.textContent = ok ? '已复制，请在电脑终端运行' : '请长按或选中命令，手动复制';
    timer = setTimeout(() => { feedback.textContent = ''; }, 4000);
  });
});
