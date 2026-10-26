import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COPY_MESSAGES, copyLink, manualCopyMessage } from './copy-link';

const LINK = 'https://app.example.com/invite/#c=abc&t=secret';

function stub(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
}

let field: HTMLInputElement;
let execCommand: ReturnType<typeof vi.fn>;

beforeEach(() => {
  field = document.createElement('input');
  field.readOnly = true;
  field.value = LINK;
  document.body.append(field);
  execCommand = vi.fn(() => false);
  stub(document, 'execCommand', execCommand);
  stub(navigator, 'clipboard', undefined);
  stub(navigator, 'share', undefined);
});

afterEach(() => {
  field.remove();
  stub(navigator, 'clipboard', undefined);
  stub(navigator, 'share', undefined);
  stub(window, 'matchMedia', undefined);
});

describe('copyLink', () => {
  it('uses the Clipboard API first, and nothing else when it works', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stub(navigator, 'clipboard', { writeText });
    expect(await copyLink(LINK, field)).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('without the Clipboard API (http on a LAN address): the copy command, on the whole field', async () => {
    execCommand.mockReturnValue(true);
    const setSelectionRange = vi.spyOn(field, 'setSelectionRange');
    expect(await copyLink(LINK, field)).toBe('copied');
    expect(execCommand).toHaveBeenCalledWith('copy');
    // iOS Safari copies only what setSelectionRange selected (select() alone isn't enough there).
    expect(setSelectionRange).toHaveBeenCalledWith(0, LINK.length);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, LINK.length]);
    expect(document.activeElement).toBe(field);
  });

  it('the copy command comes before the share sheet', async () => {
    execCommand.mockReturnValue(true);
    const share = vi.fn(() => Promise.resolve());
    stub(navigator, 'share', share);
    expect(await copyLink(LINK, field)).toBe('copied');
    expect(share).not.toHaveBeenCalled();
  });

  it('a blocked Clipboard API falls back to the copy command', async () => {
    stub(navigator, 'clipboard', { writeText: () => Promise.reject(new Error('denied')) });
    execCommand.mockReturnValue(true);
    expect(await copyLink(LINK, field)).toBe('copied');
  });

  it('a copy command that fails or throws falls back to the share sheet, with the link', async () => {
    const share = vi.fn(() => Promise.resolve());
    stub(navigator, 'share', share);
    expect(await copyLink(LINK, field)).toBe('shared');
    expect(share).toHaveBeenCalledWith({ url: LINK });
    execCommand.mockImplementation(() => {
      throw new Error('unsupported');
    });
    expect(await copyLink(LINK, field)).toBe('shared');
  });

  it('a cancelled share, or nothing at all, is manual', async () => {
    stub(navigator, 'share', () => Promise.reject(new DOMException('cancelled', 'AbortError')));
    expect(await copyLink(LINK, field)).toBe('manual');
    stub(navigator, 'share', undefined);
    expect(await copyLink(LINK, field)).toBe('manual');
  });

  it('without the field, skips the copy command', async () => {
    execCommand.mockReturnValue(true);
    expect(await copyLink(LINK, null)).toBe('manual');
    expect(execCommand).not.toHaveBeenCalled();
  });
});

describe('manualCopyMessage', () => {
  const media = (coarse: boolean) => {
    stub(window, 'matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
    }));
  };

  it('a touch screen: touch and hold', () => {
    media(true);
    expect(manualCopyMessage()).toBe(COPY_MESSAGES.manualPhone);
  });

  it('a mouse or trackpad, or no media queries: the keys', () => {
    media(false);
    expect(manualCopyMessage()).toBe(COPY_MESSAGES.manualDesktop);
    stub(window, 'matchMedia', undefined);
    expect(manualCopyMessage()).toBe(COPY_MESSAGES.manualDesktop);
  });
});
