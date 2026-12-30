import type { Matrix, MatrixInit, Point, Rect } from './types.js';

/**
 * Index of each member in a {@link Matrix}: column major, the layout of `DOMMatrix.toFloat64Array()`.
 *
 * ```
 * | m11 m21 m31 m41 |   | 0 4  8 12 |
 * | m12 m22 m32 m42 | = | 1 5  9 13 |
 * | m13 m23 m33 m43 |   | 2 6 10 14 |
 * | m14 m24 m34 m44 |   | 3 7 11 15 |
 * ```
 */
const M11 = 0;
const M12 = 1;
const M14 = 3;
const M21 = 4;
const M22 = 5;
const M24 = 7;
const M41 = 12;
const M42 = 13;
const M44 = 15;

const MEMBERS = [
  'm11',
  'm12',
  'm13',
  'm14',
  'm21',
  'm22',
  'm23',
  'm24',
  'm31',
  'm32',
  'm33',
  'm34',
  'm41',
  'm42',
  'm43',
  'm44',
] as const;

/** The 2D aliases of `DOMMatrixInit` */
const ALIASES = [
  ['a', 'm11'],
  ['b', 'm12'],
  ['c', 'm21'],
  ['d', 'm22'],
  ['e', 'm41'],
  ['f', 'm42'],
] as const;

/**
 * Stands for a rect that can't be bounded: larger than any layer, small enough to stay exact.
 * Clipping to a layer brings it back to size.
 */
const UNBOUNDED: Rect = { x: -1e9, y: -1e9, width: 2e9, height: 2e9 };

export const IDENTITY: Matrix = new Float64Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);

/**
 * Resolves a `DOMMatrixInit` like dictionary the way the DOM does:
 * `a..f` alias `m11, m12, m21, m22, m41, m42`, missing members default to identity.
 * @throws if an alias and its member disagree or if a member is not finite
 */
export function resolveMatrix(init: MatrixInit = {}): Matrix {
  const out = new Float64Array(IDENTITY);
  for (let i = 0; i < MEMBERS.length; i++) {
    const value = init[MEMBERS[i]];
    if (value !== undefined) {
      out[i] = value;
    }
  }
  for (const [alias, member] of ALIASES) {
    const value = init[alias];
    if (value === undefined) {
      continue;
    }
    const explicit = init[member];
    if (explicit !== undefined && explicit !== value) {
      throw new TypeError(
        `erase2d: matrix members "${alias}" and "${member}" disagree`,
      );
    }
    out[MEMBERS.indexOf(member)] = value;
  }
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(out[i])) {
      throw new TypeError(
        `erase2d: matrix member "${MEMBERS[i]}" is not finite`,
      );
    }
  }
  return out;
}

/** @returns `a × b`: maps a point through {@link b} first, then through {@link a} */
export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** @returns `null` if the matrix can't be inverted */
export function invert(m: Matrix): Matrix | null {
  if (isAffine2D(m)) {
    // Kept apart so that the result is exactly affine as well:
    // the general formula leaves rounding noise in the members that have to be 0 and 1.
    const a = m[M11];
    const b = m[M12];
    const c = m[M21];
    const d = m[M22];
    const e = m[M41];
    const f = m[M42];
    const det = a * d - b * c;
    if (!Number.isFinite(det) || det === 0) {
      return null;
    }
    const out = new Float64Array(IDENTITY);
    out[M11] = d / det;
    out[M12] = -b / det;
    out[M21] = -c / det;
    out[M22] = a / det;
    out[M41] = (c * f - d * e) / det;
    out[M42] = (b * e - a * f) / det;
    return out.every(Number.isFinite) ? out : null;
  }
  // cofactor expansion
  const [
    a00,
    a01,
    a02,
    a03,
    a10,
    a11,
    a12,
    a13,
    a20,
    a21,
    a22,
    a23,
    a30,
    a31,
    a32,
    a33,
  ] = m;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det =
    b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || det === 0) {
    return null;
  }
  const k = 1 / det;
  const out = new Float64Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * k,
    (a02 * b10 - a01 * b11 - a03 * b09) * k,
    (a31 * b05 - a32 * b04 + a33 * b03) * k,
    (a22 * b04 - a21 * b05 - a23 * b03) * k,
    (a12 * b08 - a10 * b11 - a13 * b07) * k,
    (a00 * b11 - a02 * b08 + a03 * b07) * k,
    (a32 * b02 - a30 * b05 - a33 * b01) * k,
    (a20 * b05 - a22 * b02 + a23 * b01) * k,
    (a10 * b10 - a11 * b08 + a13 * b06) * k,
    (a01 * b08 - a00 * b10 - a03 * b06) * k,
    (a30 * b04 - a31 * b02 + a33 * b00) * k,
    (a21 * b02 - a20 * b04 - a23 * b00) * k,
    (a11 * b07 - a10 * b09 - a12 * b06) * k,
    (a00 * b09 - a01 * b07 + a02 * b06) * k,
    (a31 * b01 - a30 * b03 - a32 * b00) * k,
    (a20 * b03 - a21 * b01 + a22 * b00) * k,
  ]);
  return out.every(Number.isFinite) ? out : null;
}

export function matrixEquals(a: Matrix, b: Matrix): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Whether the matrix maps the plane `z = 0` onto itself without perspective,
 * so that it can be expressed with the 6 members `a..f`.
 * This is what a runtime that is not {@link Backend.projective} can resample through.
 */
export function isAffine2D(m: Matrix): boolean {
  return (
    m[2] === 0 &&
    m[3] === 0 &&
    m[6] === 0 &&
    m[7] === 0 &&
    m[8] === 0 &&
    m[9] === 0 &&
    m[10] === 1 &&
    m[11] === 0 &&
    m[14] === 0 &&
    m[15] === 1
  );
}

/** Whether the matrix moves pixels by whole pixels only: no resampling is involved. */
export function isIntegerTranslation(m: Matrix): boolean {
  return (
    isAffine2D(m) &&
    m[M11] === 1 &&
    m[M12] === 0 &&
    m[M21] === 0 &&
    m[M22] === 1 &&
    Number.isInteger(m[M41]) &&
    Number.isInteger(m[M42])
  );
}

/**
 * Maps a point of the plane `z = 0`.
 * @returns `null` if the point lands on or behind the eye of a perspective matrix
 */
export function mapPoint(m: Matrix, { x, y }: Point): Point | null {
  const w = m[M14] * x + m[M24] * y + m[M44];
  if (!(w > 0)) {
    return null;
  }
  return {
    x: (m[M11] * x + m[M21] * y + m[M41]) / w,
    y: (m[M12] * x + m[M22] * y + m[M42]) / w,
  };
}

/** @returns the bounds of the mapped rect */
export function mapRect(m: Matrix, rect: Rect): Rect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < 4; i++) {
    const point = mapPoint(m, {
      x: rect.x + (i & 1 ? rect.width : 0),
      y: rect.y + (i & 2 ? rect.height : 0),
    });
    if (!point) {
      return UNBOUNDED;
    }
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * @returns the largest factor by which the matrix stretches a length of the plane `z = 0`,
 * perspective aside
 */
export function maxScale(m: Matrix): number {
  const a = m[M11];
  const b = m[M12];
  const c = m[M21];
  const d = m[M22];
  // the largest singular value of the linear part
  const s = (a * a + b * b + c * c + d * d) / 2;
  const det = a * d - b * c;
  return Math.sqrt(s + Math.sqrt(Math.max(0, s * s - det * det)));
}
