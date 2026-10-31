import type { ItemDoc } from '@pilotbin/shared';
import { Image as ImageIcon } from 'lucide-react';

import { Icon } from '../../../components/ui/icons';

/**
 * An item's thumbnail in the list (D-094): a fixed 52 × 52 box (48 on desktop rows, D-132), so rows never
 * jump while thumbnails load, loaded lazily. Decorative: the item's name is right next to it.
 * Without a photo, a neutral placeholder icon.
 */
export function PhotoThumb({ photo }: { photo: ItemDoc['photo'] }) {
  const box = 'size-13 flex-none rounded-[0.875rem] lg:size-12';
  if (photo === undefined) {
    return (
      <span
        aria-hidden="true"
        data-testid="photo-placeholder"
        className={`grid place-items-center bg-surface-sunken text-fg-muted ${box}`}
      >
        <Icon icon={ImageIcon} />
      </span>
    );
  }
  return (
    <img
      src={photo.thumbUrl}
      alt=""
      width={52}
      height={52}
      loading="lazy"
      decoding="async"
      className={`bg-surface-sunken object-cover ${box}`}
    />
  );
}
