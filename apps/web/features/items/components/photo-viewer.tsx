import type { AttachItemPhotoResult } from '@pilotbin/shared';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';

/**
 * The item's photo full-size (D-099): a native modal dialog, so the browser traps focus and
 * makes the page behind inert; Escape or Close closes it, and focus returns to the thumbnail
 * that opened it. The photo is fitted to the screen, never cropped.
 */
export function PhotoViewer({
  photo,
  itemName,
  open,
  onClose,
}: {
  photo: AttachItemPhotoResult['photo'];
  itemName: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} title={`Photo of ${itemName}`} size="wide" onCancel={onClose}>
      <img
        src={photo.url}
        alt={itemName}
        width={photo.width}
        height={photo.height}
        decoding="async"
        className="block h-auto max-h-[70vh] w-full rounded-control bg-surface-sunken object-contain"
      />
      <Button className="sm:w-auto sm:self-end" onClick={onClose}>
        Close
      </Button>
    </Dialog>
  );
}
