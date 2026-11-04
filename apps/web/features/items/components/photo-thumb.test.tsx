import type { ItemDoc } from '@pilotbin/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { ItemRow } from './item-row';

/** Thumbnails in the list (D-094): fixed size, lazy, decorative; a neutral placeholder without. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const THUMB =
  'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/t?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e';
const item = (photo?: ItemDoc['photo']) =>
  ({
    name: 'Tiramisu',
    nameLower: 'tiramisu',
    sku: 'TR-1',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 9,
    minQuantity: 2,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts,
    createdBy: 'a',
    createdByName: 'A',
    updatedAt: ts,
    updatedBy: 'a',
    version: 1,
    ...(photo === undefined ? {} : { photo }),
  }) as unknown as ItemDoc;
const renderRow = (photo?: ItemDoc['photo']) =>
  render(
    <ul>
      <ItemRow
        companyId={C}
        listed={{ id: 'itemAAAAAAAAAAAAAAA1', item: item(photo) }}
        names={null}
        isManager={false}
        canWrite={false}
        canAdd={false}
        onAsk={() => undefined}
        onArchive={() => undefined}
        onReport={() => undefined}
        onFollowUp={() => undefined}
      />
    </ul>,
  );

describe('list thumbnails', () => {
  it('a photo: its thumbnail, 44 × 44, loaded lazily, decorative (the name is beside it)', async () => {
    const { container } = renderRow({
      url: THUMB,
      thumbUrl: THUMB,
      width: 1600,
      height: 1200,
    } as NonNullable<ItemDoc['photo']>);
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe(THUMB);
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('width')).toBe('52');
    expect(img?.getAttribute('height')).toBe('52');
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.className).toContain('size-13');
    // The link's name is the item, not the picture.
    expect(screen.getByRole('link').textContent).toContain('Tiramisu');
    expect(screen.queryByRole('img')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('the phone card keeps its status chip, with its dot and its text (owner, D-094)', () => {
    const { container } = renderRow({
      url: THUMB,
      thumbUrl: THUMB,
      width: 1600,
      height: 1200,
    } as NonNullable<ItemDoc['photo']>);
    const phoneChip = container.querySelector('.lg\\:hidden .rounded-full.inline-flex');
    expect(phoneChip?.textContent).toBe('In stock');
    expect(phoneChip?.querySelector('span[aria-hidden="true"].rounded-full')).not.toBeNull();
  });

  it('no photo: a neutral placeholder in the same box', async () => {
    const { container } = renderRow();
    expect(container.querySelector('img')).toBeNull();
    const placeholder = screen.getByTestId('photo-placeholder');
    expect(placeholder.getAttribute('aria-hidden')).toBe('true');
    expect(placeholder.className).toContain('size-13');
    expect(placeholder.className).toContain('bg-surface-sunken');
    await expectNoAxeViolations(container);
  });
});
