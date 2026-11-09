import { afterEach, describe, expect, it, vi } from 'vitest';

import { saveExport, XLSX_CONTENT_TYPE } from './save-export';

const state = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: unknown[]) => {
    state.calls.push(args);
    return () =>
      Promise.resolve({
        data: {
          fileName: 'Pilotbin-Acme-2026-11-09.xlsx',
          contentBase64: 'UEsDBA==',
          itemRows: 0,
          historyRows: 0,
        },
      });
  },
}));
vi.mock('../../lib/firebase/client', () => ({ getFunctionsClient: () => ({}) }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saveExport (D-173)', () => {
  it('saves the bytes the server sent, as an xlsx, under its name', async () => {
    let blob: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob;
      return 'blob:export';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clicked: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download });
    });
    saveExport('UEsDBA==', 'Pilotbin-Acme-2026-11-09.xlsx');
    expect(clicked).toEqual([{ href: 'blob:export', download: 'Pilotbin-Acme-2026-11-09.xlsx' }]);
    expect(blob?.type).toBe(XLSX_CONTENT_TYPE);
    expect([...new Uint8Array(await (blob as Blob).arrayBuffer())]).toEqual([0x50, 0x4b, 3, 4]);
  });
});

describe('the call', () => {
  it("waits the function's 300 s, not the SDK's 70 s", async () => {
    const { exportData } = await import('./api/exports-client');
    await exportData(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      { history: 'none', includeArchived: false },
      '0f8fad5b-d9cb-469f-a165-70867728950e',
    );
    expect(state.calls).toEqual([[{}, 'exportData', { timeout: 300_000 }]]);
  });
});
