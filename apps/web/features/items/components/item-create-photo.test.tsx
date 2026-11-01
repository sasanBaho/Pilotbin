import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as EncodeModule from '../photos/encode-photo';
import type * as UploadModule from '../photos/upload-photo';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext } from '../../company/entitlement-context';

/** Add item with a photo (D-094): chosen first, sent after the save; a failure keeps the item. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NEW_ID = 'itemNEWNEWNEWNEWNEW1';
const state = vi.hoisted(() => ({
  replace: vi.fn(),
  createItem: vi.fn(),
  encode: vi.fn(),
  upload: vi.fn(),
}));
// The company's switches, loaded at their defaults (D-135, D-138).
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({
    name: null,
    timeZone: null,
    switches: {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => ({
    data: {
      state: 'ready',
      units: [{ label: 'each', precision: 0 }],
      fields: [],
    },
    reload: vi.fn(),
  }),
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: { category: {}, supplier: {}, location: {} },
  }),
  rememberReferenceName: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ createItem: state.createItem }));
vi.mock('../../catalog/api/catalog-client', () => ({ createReferenceEntry: vi.fn() }));
vi.mock('../photos/encode-photo', async (importOriginal) => ({
  ...(await importOriginal<typeof EncodeModule>()),
  encodePhoto: state.encode,
}));
vi.mock('../photos/upload-photo', async (importOriginal) => ({
  ...(await importOriginal<typeof UploadModule>()),
  uploadItemPhoto: state.upload,
}));

import { PhotoProblem } from '../photos/encode-photo';
import { PHOTO_MESSAGES } from '../photos/photo-messages';
import { PhotoUploadFailed } from '../photos/upload-photo';
import { ItemCreateView } from './item-create-view';
import { CHOOSER_TEXT } from './photo-chooser';

/** Any upload session (its own tests are in upload-photo.test.ts). */
const SESSION: unknown = expect.objectContaining({
  intentRequestId: expect.any(String) as unknown,
});
const encoded = { photo: new Blob(['p']), thumb: new Blob(['t']), width: 64, height: 48 };
const PHOTO = {
  url: 'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/a?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e',
  thumbUrl:
    'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/b?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e',
  width: 64,
  height: 48,
};
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

function renderView() {
  return render(
    <CompanyContext value={{ companyId: C, role: 'employee' }}>
      <EntitlementContext
        value={{
          entitlement: {
            state: 'ready',
            value: {
              accessMode: 'full',
              readOnlyReason: null,
              subscriptionStatus: 'trialing',
              trialEndsAt: Date.now(),
              showTrialBanner: false,
            } satisfies GetEntitlementResult,
          },
          refresh: vi.fn(),
        }}
      >
        <ItemCreateView />
      </EntitlementContext>
    </CompanyContext>,
  );
}
async function choosePhoto(container: HTMLElement) {
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['x'], 'cake.jpg', { type: 'image/jpeg' })] },
    });
    await settle();
  });
}
async function save() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tiramisu' } });
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    await settle();
  });
}

beforeEach(() => {
  state.replace.mockReset();
  state.createItem.mockReset();
  state.encode.mockReset();
  state.upload.mockReset();
  state.createItem.mockResolvedValue({ id: NEW_ID, created: true });
  state.encode.mockResolvedValue(encoded);
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
});

describe('the optional photo on Add item', () => {
  it('chosen: a preview; saved: the item first, then the photo, then the item’s page', async () => {
    state.upload.mockResolvedValue({ applied: true, replaced: false, photo: PHOTO });
    const { container } = renderView();
    // The tile (D-119; D-130): first on the form, on the dark item card, a fixed square,
    // "Choose a photo" only.
    const tile = screen.getByRole('button', { name: CHOOSER_TEXT.choose });
    expect(container.querySelector('form')?.firstElementChild?.contains(tile)).toBe(true);
    expect(tile.className).toMatch(/\bsize-24\b.*\blg:size-\[132px\]/);
    expect(tile.closest('[data-item-card]')).not.toBeNull();
    expect(tile.textContent).toBe(CHOOSER_TEXT.choose);
    await choosePhoto(container);
    // Chosen: the photo fills the tile, which says "Change photo".
    expect(container.querySelector<HTMLImageElement>('[data-photo-tile] img')?.src).toBe(
      'blob:preview',
    );
    expect(screen.getByRole('button', { name: CHOOSER_TEXT.change })).toBeTruthy();
    await expectNoAxeViolations(container);
    await save();
    expect(state.createItem).toHaveBeenCalledTimes(1);
    expect(state.upload).toHaveBeenCalledWith(C, NEW_ID, encoded, SESSION, expect.any(Function));
    expect(state.createItem.mock.invocationCallOrder[0]).toBeLessThan(
      state.upload.mock.invocationCallOrder[0] ?? 0,
    );
    expect(state.replace).toHaveBeenCalledWith(`/c/items/item/?item=${NEW_ID}&company=${C}`);
  });

  it('no photo: saved and opened as before, nothing uploaded', async () => {
    renderView();
    await save();
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledTimes(1);
  });

  it('a picture that can’t be used says why at once; the item still saves without it', async () => {
    state.encode.mockRejectedValue(new PhotoProblem('heic'));
    const { container } = renderView();
    await choosePhoto(container);
    expect(screen.getByText(PHOTO_MESSAGES.heic)).toBeTruthy();
    await expectNoAxeViolations(container);
    await save();
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledTimes(1);
  });

  it('"Don’t add a photo" drops the choice', async () => {
    const { container } = renderView();
    await choosePhoto(container);
    fireEvent.click(screen.getByRole('button', { name: CHOOSER_TEXT.clear }));
    expect(container.querySelector('[data-photo-tile] img')).toBeNull();
    await save();
    expect(state.upload).not.toHaveBeenCalled();
  });

  it('a failed upload: "Item saved, photo failed, try again", the item kept; Try again sends the same photo', async () => {
    state.upload
      .mockRejectedValueOnce(new PhotoUploadFailed())
      .mockResolvedValueOnce({ applied: true, replaced: false, photo: PHOTO });
    const { container } = renderView();
    await choosePhoto(container);
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      `${PHOTO_MESSAGES.itemSavedPhotoFailed}${PHOTO_MESSAGES.uploadFailed}`,
    );
    expect(document.activeElement).toBe(alert);
    expect(screen.getByText(/“Tiramisu” is saved/)).toBeTruthy();
    expect(state.replace).not.toHaveBeenCalled();
    expect(
      screen.getByRole('link', { name: 'Open the item without a photo' }).getAttribute('href'),
    ).toMatch(new RegExp(`^/c/items/item/?\\?item=${NEW_ID}&company=${C}$`));
    await expectNoAxeViolations(container);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await settle();
    });
    // The item is not created again; the same photo goes to the same item, with the same
    // session (the same intent): a retry never makes a second photo.
    expect(state.upload.mock.calls[1]?.[3]).toBe(state.upload.mock.calls[0]?.[3]);
    expect(state.createItem).toHaveBeenCalledTimes(1);
    expect(state.upload).toHaveBeenLastCalledWith(
      C,
      NEW_ID,
      encoded,
      SESSION,
      expect.any(Function),
    );
    expect(state.replace).toHaveBeenCalledWith(`/c/items/item/?item=${NEW_ID}&company=${C}`);
  });

  it('rate limiting after the save says how long to wait, and keeps the item', async () => {
    state.upload.mockRejectedValue(
      Object.assign(new Error('RATE_LIMITED [429]'), { details: { retryAfterSeconds: 30 } }),
    );
    const { container } = renderView();
    await choosePhoto(container);
    await save();
    expect(screen.getByRole('alert').textContent).toContain(
      'Too many attempts. Try again in 30 seconds.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a double tap on Add item creates one item and sends one photo', async () => {
    state.upload.mockReturnValue(new Promise(() => undefined));
    const { container } = renderView();
    await choosePhoto(container);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tiramisu' } });
    await act(async () => {
      const button = screen.getByRole('button', { name: 'Add item' });
      fireEvent.submit(button);
      fireEvent.submit(button);
      await settle();
    });
    expect(state.createItem).toHaveBeenCalledTimes(1);
    expect(state.upload).toHaveBeenCalledTimes(1);
  });
});
