import type { Rect } from './types.js';

export function isEmptyRect(rect: Rect): boolean {
  return !(rect.width > 0 && rect.height > 0);
}

/** @returns the bounds of both, an empty rect counts for nothing */
export function union(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || isEmptyRect(a)) {
    return b && !isEmptyRect(b) ? b : null;
  }
  if (!b || isEmptyRect(b)) {
    return a;
  }
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** @returns `null` if they don't overlap */
export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** Grows the rect to whole pixels. */
export function roundOut(rect: Rect): Rect {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  return {
    x,
    y,
    width: Math.ceil(rect.x + rect.width) - x,
    height: Math.ceil(rect.y + rect.height) - y,
  };
}

/** Grows the rect by {@link by} on each side. */
export function inflate(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

/**
 * Rounds outward and clips to a buffer of {@link width} × {@link height} pixels.
 * @returns `null` if nothing of the rect is inside
 */
export function clipToSize(
  rect: Rect,
  width: number,
  height: number,
): Rect | null {
  if (isEmptyRect(rect)) {
    return null;
  }
  return intersect(roundOut(rect), { x: 0, y: 0, width, height });
}

export function containsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}
