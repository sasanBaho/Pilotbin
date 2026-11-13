import type { CameraProblem } from './scan-code';

/** The in-app scanner's words (D-179 §9). */
export const SCANNER_MESSAGES = {
  title: 'Scan',
  intro: 'Point your camera at a Pilotbin item label to open that item.',
  start: 'Start camera',
  stop: 'Stop camera',
  again: 'Scan again',
  tryAgain: 'Try again',
  close: 'Close',
  starting: 'Starting the camera…',
  scanning: 'Looking for a label…',
  checking: 'Opening the item…',
  video: 'Camera view',
  camera: {
    denied:
      "Pilotbin can't use your camera. Allow camera access for this site in your browser's settings, then try again. You can also scan the label with your phone's Camera app.",
    no_camera: 'No camera was found on this device.',
    unsupported:
      "This browser can't scan labels here. Scan the label with your phone's Camera app, or type the item name.",
    failed: "The camera couldn't start. Try again.",
  } satisfies Record<CameraProblem, string>,
  notLabel: "This QR code isn't a Pilotbin item label.",
  notFound: 'This item was not found in this company.',
  error: "We couldn't check that label. Check your connection and try again.",
  typeInstead: 'Type the item name instead',
  nameLabel: 'Item name',
  search: 'Search',
} as const;
