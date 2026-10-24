import type { AttachItemPhotoResult, ItemDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as EncodeModule from '../photos/encode-photo';
import type * as UploadModule from '../photos/upload-photo';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => ({
  encode: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../photos/encode-photo', async (importOriginal) => ({
  ...(await importOriginal<typeof EncodeModule>()),
  encodePhoto: state.encode,
}));
vi.mock('../photos/upload-photo', async (importOriginal) => ({
  ...(await importOriginal<typeof UploadModule>()),
  uploadItemPhoto: state.upload,
}));
vi.mock('../api/items-client', () => ({ removeItemPhoto: state.remove }));

import { PhotoProblem } from '../photos/encode-photo';
import { PHOTO_MESSAGES } from '../photos/photo-messages';
import { PhotoUploadFailed, type UploadStage } from '../photos/upload-photo';
import { ItemPhoto } from './item-photo';

/** The item page's photo (D-094): every state, with axe. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const url = (file: string, token = '0f8fad5b-d9cb-469f-a165-70867728950e') =>
  `https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/${file}?alt=media&token=${token}`;
const PHOTO = {
  url: url('a.jpg'),
  thumbUrl: url('a-thumb.jpg'),
  width: 1600,
  height: 1200,
} as NonNullable<ItemDoc['photo']>;
const NEW: AttachItemPhotoResult['photo'] = {
  url: url('b.jpg'),
  thumbUrl: url('b-thumb.jpg'),
  width: 1200,
  height: 1600,
};
const encoded = { photo: new Blob(['p']), thumb: new Blob(['t']), width: 1200, height: 1600 };
const failure = (code: string, details?: object) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });
const onEntitlementChange = vi.fn();
/** Any upload session (its own tests are in upload-photo.test.ts). */
const SESSION: unknown = expect.objectContaining({
  intentRequestId: expect.any(String) as unknown,
});

function renderPhoto(photo?: ItemDoc['photo'], canChange = true) {
  return render(
    <ItemPhoto
      companyId={C}
      itemId={ITEM}
      itemName="Tiramisu"
      photo={photo}
      canChange={canChange}
      onEntitlementChange={onEntitlementChange}
    />,
  );
}
const fileInput = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
const pick = async (container: HTMLElement, name = 'cake.jpg') => {
  await act(async () => {
    fireEvent.change(fileInput(container), {
      target: { files: [new File(['x'], name, { type: 'image/jpeg' })] },
    });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};
const live = () => screen.getByText((_, el) => el?.getAttribute('aria-live') === 'polite');
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};

beforeEach(() => {
  state.encode.mockReset();
  state.upload.mockReset();
  state.remove.mockReset();
  onEntitlementChange.mockReset();
  state.encode.mockResolvedValue(encoded);
});

describe('showing the photo', () => {
  it('no photo: a neutral placeholder and "Add photo"; the button opens the picker', async () => {
    const { container } = renderPhoto();
    expect(screen.getByText('No photo yet')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
    const input = fileInput(container);
    expect(input.accept).toBe('image/*');
    // Any picture; no `capture`, so phones offer both the camera and the library.
    expect(input.hasAttribute('capture')).toBe(false);
    const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Add photo' }));
    expect(click).toHaveBeenCalledTimes(1);
    await expectNoAxeViolations(container);
  });

  it('a photo: shown full, named by the item, sized from its own dimensions so nothing jumps', async () => {
    const { container } = renderPhoto(PHOTO);
    const img = screen.getByRole<HTMLImageElement>('img', { name: 'Tiramisu' });
    expect(img.src).toBe(PHOTO.url);
    expect(img.getAttribute('width')).toBe('1600');
    expect(img.getAttribute('height')).toBe('1200');
    expect(screen.getByRole('button', { name: 'Replace photo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('no controls without write access or on an archived item; the photo still shows', async () => {
    const { container } = renderPhoto(PHOTO, false);
    expect(screen.getByRole('img', { name: 'Tiramisu' })).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await expectNoAxeViolations(container);
  });
});

describe('adding and replacing', () => {
  it('progress in the live region and a progress bar, then "Photo added." and the photo', async () => {
    let finish: (value: AttachItemPhotoResult) => void = () => undefined;
    state.upload.mockImplementation(
      (_c: string, _i: string, _e: unknown, _s: unknown, onStage: (s: UploadStage) => void) => {
        onStage({ stage: 'uploading', percent: 40 });
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const { container } = renderPhoto();
    await pick(container);
    expect(state.encode).toHaveBeenCalledTimes(1);
    expect(state.upload).toHaveBeenCalledWith(C, ITEM, encoded, SESSION, expect.any(Function));
    expect(live().textContent).toBe('Uploading the photo… 40%');
    const bar = screen.getByRole('progressbar', { name: 'Photo upload' });
    expect(bar.getAttribute('value')).toBe('40');
    expect(screen.getByRole('button', { name: 'Add photo' }).hasAttribute('disabled')).toBe(true);
    await expectNoAxeViolations(container);
    await act(async () => {
      finish({ applied: true, replaced: false, photo: NEW });
      await Promise.resolve();
    });
    await flush();
    expect(live().textContent).toBe(PHOTO_MESSAGES.added);
    expect(screen.getByRole<HTMLImageElement>('img', { name: 'Tiramisu' }).src).toBe(NEW.url);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('button', { name: 'Replace photo' }).hasAttribute('disabled')).toBe(
      false,
    );
  });

  it('replacing says "Photo replaced."', async () => {
    state.upload.mockResolvedValue({ applied: true, replaced: true, photo: NEW });
    const { container } = renderPhoto(PHOTO);
    await pick(container);
    expect(live().textContent).toBe(PHOTO_MESSAGES.replaced);
    expect(screen.getByRole<HTMLImageElement>('img', { name: 'Tiramisu' }).src).toBe(NEW.url);
  });

  it('a double tap makes one upload: a second pick while one is on its way is ignored', async () => {
    state.upload.mockReturnValue(new Promise(() => undefined));
    const { container } = renderPhoto();
    await pick(container, 'one.jpg');
    await pick(container, 'two.jpg');
    expect(state.encode).toHaveBeenCalledTimes(1);
    expect(state.upload).toHaveBeenCalledTimes(1);
  });

  it('the same file can be chosen again after a failure (the picker is cleared)', async () => {
    state.upload.mockRejectedValueOnce(new PhotoUploadFailed()).mockResolvedValueOnce({
      applied: true,
      replaced: false,
      photo: NEW,
    });
    const { container } = renderPhoto();
    await pick(container);
    expect(fileInput(container).value).toBe('');
    await pick(container);
    expect(state.upload).toHaveBeenCalledTimes(2);
    expect(live().textContent).toBe(PHOTO_MESSAGES.added);
  });
});

describe('Try again after a failed upload (owner, D-094: never a second photo)', () => {
  it('sends the same photo with the same session; a new pick starts a new session', async () => {
    state.upload
      .mockRejectedValueOnce(new PhotoUploadFailed())
      .mockResolvedValueOnce({ applied: true, replaced: false, photo: NEW })
      .mockResolvedValueOnce({ applied: true, replaced: true, photo: NEW });
    const { container } = renderPhoto();
    await pick(container);
    expect(screen.getByRole('alert').textContent).toBe(PHOTO_MESSAGES.uploadFailed);
    await expectNoAxeViolations(container);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(state.encode).toHaveBeenCalledTimes(1);
    expect(state.upload.mock.calls[1]?.[2]).toBe(state.upload.mock.calls[0]?.[2]);
    expect(state.upload.mock.calls[1]?.[3]).toBe(state.upload.mock.calls[0]?.[3]);
    expect(live().textContent).toBe(PHOTO_MESSAGES.added);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await pick(container, 'another.jpg');
    expect(state.upload.mock.calls[2]?.[3]).not.toBe(state.upload.mock.calls[0]?.[3]);
  });

  it('no Try again when the picture itself could not be used', async () => {
    state.encode.mockRejectedValue(new PhotoProblem('unsupported'));
    const { container } = renderPhoto();
    await pick(container);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('refusals, in plain words, as a focused alert', () => {
  it.each([
    [
      'a file this browser cannot open',
      () => new PhotoProblem('unsupported'),
      'encode',
      PHOTO_MESSAGES.unsupported,
    ],
    ['a HEIC photo outside Safari', () => new PhotoProblem('heic'), 'encode', PHOTO_MESSAGES.heic],
    [
      'a photo too large to process',
      () => new PhotoProblem('too-large'),
      'encode',
      PHOTO_MESSAGES.tooLarge,
    ],
    ['an upload that failed', () => new PhotoUploadFailed(), 'upload', PHOTO_MESSAGES.uploadFailed],
    [
      'a photo the server refused',
      () => failure('PHOTO_INVALID'),
      'upload',
      PHOTO_MESSAGES.refused,
    ],
    [
      'an upload that took too long',
      () => failure('UPLOAD_EXPIRED'),
      'upload',
      PHOTO_MESSAGES.expired,
    ],
    [
      'rate limiting, with the seconds to wait',
      () => failure('RATE_LIMITED', { retryAfterSeconds: 42 }),
      'upload',
      'Too many attempts. Try again in 42 seconds.',
    ],
    [
      'an item archived meanwhile',
      () => failure('ITEM_ARCHIVED'),
      'upload',
      PHOTO_MESSAGES.archived,
    ],
  ] as const)('%s', async (_label, make, step, message) => {
    if (step === 'encode') state.encode.mockRejectedValue(make());
    else state.upload.mockRejectedValue(make());
    const { container } = renderPhoto();
    await pick(container);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(document.activeElement).toBe(alert);
    expect(live().textContent).toBe('');
    expect(screen.getByText('No photo yet')).toBeTruthy();
    if (step === 'encode') expect(state.upload).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('a refusal that changes access refreshes the entitlement', async () => {
    state.upload.mockRejectedValue(failure('ENTITLEMENT_READ_ONLY'));
    const { container } = renderPhoto();
    await pick(container);
    expect(onEntitlementChange).toHaveBeenCalledTimes(1);
  });
});

describe('removing', () => {
  it('asks first; confirming removes it, says "Photo removed." and moves focus to "Add photo"', async () => {
    state.remove.mockResolvedValue({ removed: true });
    const { container } = renderPhoto(PHOTO);
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Remove the photo of “Tiramisu”?')).toBeTruthy();
    await expectNoAxeViolations(container.ownerDocument.body);
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Remove photo' }));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(state.remove).toHaveBeenCalledWith(C, ITEM, expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(screen.queryByRole('img', { name: 'Tiramisu' })).toBeNull();
    expect(screen.getByText('No photo yet')).toBeTruthy();
    expect(live().textContent).toBe(PHOTO_MESSAGES.removed);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add photo' }));
  });

  it('Cancel keeps the photo', () => {
    renderPhoto(PHOTO);
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(state.remove).not.toHaveBeenCalled();
    expect(screen.getByRole('img', { name: 'Tiramisu' })).toBeTruthy();
  });

  it('a refused remove keeps the photo and says why', async () => {
    state.remove.mockRejectedValue(failure('ITEM_ARCHIVED'));
    renderPhoto(PHOTO);
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove photo' }),
      );
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(screen.getByRole('alert').textContent).toBe(PHOTO_MESSAGES.archived);
    expect(screen.getByRole('img', { name: 'Tiramisu' })).toBeTruthy();
  });
});
