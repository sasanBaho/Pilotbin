import { describe, expect, it } from 'vitest';

import { focusHeading } from './quiet-focus';

/** A heading takes focus on each step; its ring shows only after keyboard use (6b review). */
const heading = () => {
  const h = document.createElement('h1');
  h.tabIndex = -1;
  document.body.append(h);
  return h;
};

describe('focusHeading', () => {
  it('after a pointer (or nothing yet): focused, marked quiet, so no ring', () => {
    window.dispatchEvent(new Event('pointerdown'));
    const h = heading();
    focusHeading(h);
    expect(document.activeElement).toBe(h);
    expect(h.hasAttribute('data-quiet-focus')).toBe(true);
  });

  it('after a key: focused, not quiet, so the ring shows', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const h = heading();
    focusHeading(h);
    expect(document.activeElement).toBe(h);
    expect(h.hasAttribute('data-quiet-focus')).toBe(false);
  });

  it('the quiet mark goes when focus leaves', () => {
    window.dispatchEvent(new Event('pointerdown'));
    const h = heading();
    focusHeading(h);
    h.blur();
    expect(h.hasAttribute('data-quiet-focus')).toBe(false);
  });
});
