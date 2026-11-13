'use client';

import type { CompanyId } from '@pilotbin/shared';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { qrRuns } from '../../labels/qr-code';
import { isItemId, itemLinkUrl, scanOrigin } from '../../scan/item-link';

export const ITEM_QR_MESSAGES = {
  label: 'QR code',
  image: (name: string) => `QR code for ${name}. Scanning it opens this item in Pilotbin.`,
  print: (name: string) => `Print a label for ${name}`,
} as const;

/** The QR standard's white margin, in modules. */
const QUIET_ZONE = 4;

/** The code as one SVG path: a rectangle per run of dark modules, offset by the quiet zone. */
export function qrSvgPath(url: string): { size: number; d: string } {
  const { size, runs } = qrRuns(url);
  const d = runs
    .map(
      ([x, y, w]) =>
        `M${String(x + QUIET_ZONE)} ${String(y + QUIET_ZONE)}h${String(w)}v1h-${String(w)}z`,
    )
    .join('');
  return { size: size + 2 * QUIET_ZONE, d };
}

/**
 * The item's QR code on its page (D-179 follow-up): the same link its printed label holds
 * (`<origin>/i/?id=<itemId>`), drawn here from the item's ID, so every item has one; nothing is
 * stored. Managers get a print button beside it: the labels page with this item chosen (as the ⋯
 * menu's Print label), which prints in every access mode, printing being a read.
 */
export function ItemQr({
  companyId,
  itemId,
  itemName,
  canPrint,
}: {
  companyId: CompanyId;
  itemId: string;
  itemName: string;
  canPrint: boolean;
}) {
  // The origin is the browser's (or the configured app address): known only after mounting.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(isItemId(itemId) ? itemLinkUrl(scanOrigin(), itemId) : null);
  }, [itemId]);
  const code = useMemo(() => (url === null ? null : qrSvgPath(url)), [url]);
  if (!isItemId(itemId)) return null;

  return (
    <span className="flex items-center gap-3">
      {code === null ? (
        <span aria-hidden="true" className="block size-24 rounded-sm bg-surface-sunken" />
      ) : (
        // Dark on white whatever the theme (#1E2530, the darkest colour D-078 allows): a reader needs the contrast, and the quiet zone is
        // part of the image.
        <svg
          role="img"
          aria-label={ITEM_QR_MESSAGES.image(itemName)}
          viewBox={`0 0 ${String(code.size)} ${String(code.size)}`}
          shapeRendering="crispEdges"
          className="block size-24 flex-none rounded-sm"
          data-item-qr=""
        >
          <rect width={code.size} height={code.size} fill="#ffffff" />
          <path d={code.d} fill="#1e2530" />
        </svg>
      )}
      {canPrint ? (
        <Link
          href={companyHref(companyId, 'labels', { item: itemId })}
          aria-label={ITEM_QR_MESSAGES.print(itemName)}
          title={ITEM_QR_MESSAGES.print(itemName)}
          className="grid size-11 flex-none place-items-center rounded-full border border-border-strong bg-surface text-fg hover:bg-surface-sunken"
        >
          <Icon icon={Printer} className="size-5" strokeWidth={2.2} />
        </Link>
      ) : null}
    </span>
  );
}
