/**
 * Moving focus to a heading when a step or a state changes (AI guide §4.23), with its focus ring
 * only when the person is using the keyboard (the owner's 6b review). Browsers count a script's
 * focus as `:focus-visible` after a page load, which drew the ring around headings nobody
 * tabbed to. So the last input is remembered here, and a heading focused after a pointer (or
 * before any input) is marked `data-quiet-focus`, which globals.css draws without a ring.
 */
let keyboard = false;

if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.metaKey && !event.ctrlKey && !event.altKey) keyboard = true;
    },
    true,
  );
  window.addEventListener(
    'pointerdown',
    () => {
      keyboard = false;
    },
    true,
  );
}

export function focusHeading(element: HTMLElement): void {
  if (keyboard) {
    element.removeAttribute('data-quiet-focus');
  } else {
    element.setAttribute('data-quiet-focus', '');
    element.addEventListener(
      'blur',
      () => {
        element.removeAttribute('data-quiet-focus');
      },
      { once: true },
    );
  }
  element.focus();
}
