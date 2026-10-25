import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { OrderLinkText, WhereToOrder } from './order-link';

/** The order link's own check before it becomes an href (D-097). */
describe('order links render only safe addresses', () => {
  it.each([
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'http://shop.example.com/',
    'https://user:pw@shop.example.com/',
    'https://shop.example.com/a b',
    '<a href="javascript:alert(1)">x</a>',
  ])('%j renders nothing', (orderLink) => {
    for (const Component of [OrderLinkText, WhereToOrder]) {
      const { container, unmount } = render(<Component orderLink={orderLink} />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('undefined renders nothing', () => {
    expect(render(<OrderLinkText orderLink={undefined} />).container.innerHTML).toBe('');
  });

  it('the host is text, never markup', () => {
    const { container } = render(<OrderLinkText orderLink="https://shop.example.com/<b>x</b>" />);
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      'https://shop.example.com/%3Cb%3Ex%3C/b%3E',
    );
  });
});
