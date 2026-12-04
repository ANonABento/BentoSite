/**
 * The shared-element morph between a board card and the viewfinder.
 *
 * Opening, the card's picture lifts off the board and flies into the
 * gallery: a "ghost" copy starts exactly where the card draws it (same crop,
 * focal point, zoom, hover scale and filter, all read off the live <img>),
 * its frame grows to the gallery's image box while the picture inside it
 * opens out from the card's crop to the whole, uncropped image. It lands on
 * the gallery's own image and fades, so the swap is invisible. Closing
 * flies it back into the card.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MorphSource {
  /** The card's <img>, hidden while its picture is "in" the viewfinder. */
  img: HTMLImageElement;
  src: string;
  /** Natural width / height. */
  aspect: number;
  objectPosition: string;
  /** The compartment that crops the picture, on screen. */
  clip: Box;
  /** The <img> box on screen (after zoom, hover scale and parallax). */
  image: Box;
  radius: number;
  filter: string;
}

function box(r: DOMRect): Box {
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Read where and how the card draws its picture right now. */
export function measureSource(img: HTMLImageElement): MorphSource | null {
  const clipEl = img.closest<HTMLElement>('[data-morph-clip]');
  if (!clipEl || !img.naturalWidth || !img.isConnected) return null;
  const clipRect = clipEl.getBoundingClientRect();
  const style = getComputedStyle(img);
  const cell = img.closest<HTMLElement>('[data-bento-cell]');
  // Radius in screen px: the board is drawn scaled.
  const scale = cell && cell.offsetWidth ? cell.getBoundingClientRect().width / cell.offsetWidth : 1;
  const radius = cell ? parseFloat(getComputedStyle(cell).borderTopLeftRadius) * scale || 0 : 0;
  return {
    img,
    src: img.currentSrc || img.src,
    aspect: img.naturalWidth / img.naturalHeight,
    objectPosition: style.objectPosition,
    clip: box(clipRect),
    image: box(img.getBoundingClientRect()),
    radius,
    filter: style.filter === 'none' ? 'brightness(1) saturate(1)' : style.filter,
  };
}

/**
 * The card this project opened from: of the cards showing it (the board
 * repeats), the one nearest the click's origin rect, if it has a picture.
 */
export function findMorphSource(projectId: string, origin: Box | null): MorphSource | null {
  if (!origin) return null;
  const cx = origin.x + origin.width / 2;
  const cy = origin.y + origin.height / 2;
  let best: HTMLImageElement | null = null;
  let bestDist = Infinity;
  for (const cell of document.querySelectorAll<HTMLElement>(`[data-bento-cell][data-card-id="${CSS.escape(projectId)}"]`)) {
    const img = cell.querySelector<HTMLImageElement>('[data-morph-clip] img');
    if (!img) continue;
    const r = cell.getBoundingClientRect();
    const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
    if (d < bestDist) {
      bestDist = d;
      best = img;
    }
  }
  // Too far off means the origin wasn't this card (e.g. an intro job row).
  return best && bestDist < Math.max(origin.width, origin.height) ? measureSource(best) : null;
}

/** The whole picture, uncropped and centred in `frame` (object-fit: contain). */
export function containIn(frame: Box, aspect: number): Box {
  const width = Math.min(frame.width, frame.height * aspect);
  const height = width / aspect;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}

export function relative(inner: Box, outer: Box): Box {
  return { x: inner.x - outer.x, y: inner.y - outer.y, width: inner.width, height: inner.height };
}

export function toMotion(b: Box) {
  return { left: b.x, top: b.y, width: b.width, height: b.height };
}
