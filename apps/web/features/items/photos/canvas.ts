/** A canvas of this size (its own module so tests can stand in for it: jsdom has no canvas). */
export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}
