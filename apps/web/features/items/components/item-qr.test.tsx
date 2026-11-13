import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { qrRuns } from '../../labels/qr-code';
import { ITEM_QR_MESSAGES, ItemQr, qrSvgPath } from './item-qr';

const C = 'a'.repeat(32);
const ID = 'abcDEF0123456789wxyz';

describe('the item’s QR code (D-179 follow-up)', () => {
  it('the path draws exactly the label’s modules, inside a 4-module quiet zone', () => {
    const url = `https://app.pilotbin.com/i/?id=${ID}`;
    const { size, runs } = qrRuns(url);
    const svg = qrSvgPath(url);
    expect(svg.size).toBe(size + 8);
    expect(svg.d.match(/M/g)).toHaveLength(runs.length);
    const [x, y, w] = runs[0] ?? [0, 0, 0];
    expect(
      svg.d.startsWith(`M${String(x + 4)} ${String(y + 4)}h${String(w)}v1h-${String(w)}z`),
    ).toBe(true);
  });

  it('this page’s origin and the item’s link, dark on white, with an accessible name', async () => {
    const { container } = render(<ItemQr companyId={C} itemId={ID} itemName="Tiramisu" canPrint />);
    const image = await screen.findByRole('img', { name: ITEM_QR_MESSAGES.image('Tiramisu') });
    const expected = qrSvgPath(`${window.location.origin}/i/?id=${ID}`);
    expect(image.querySelector('path')?.getAttribute('d')).toBe(expected.d);
    expect(image.querySelector('path')?.getAttribute('fill')).toBe('#1e2530');
    expect(image.querySelector('rect')?.getAttribute('fill')).toBe('#ffffff');
    const print = screen.getByRole('link', { name: ITEM_QR_MESSAGES.print('Tiramisu') });
    expect(print.className).toContain('size-11');
    await expectNoAxeViolations(container);
  });

  it('no print button unless allowed; nothing at all for a bad ID', async () => {
    const { unmount } = render(
      <ItemQr companyId={C} itemId={ID} itemName="Tiramisu" canPrint={false} />,
    );
    await screen.findByRole('img');
    expect(screen.queryByRole('link')).toBeNull();
    unmount();
    const bad = render(<ItemQr companyId={C} itemId="../x" itemName="Tiramisu" canPrint />);
    expect(bad.container.innerHTML).toBe('');
  });
});
