import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  invert,
  isAffine2D,
  isIntegerTranslation,
  mapPoint,
  mapRect,
  matrixEquals,
  maxScale,
  multiply,
  resolveMatrix,
} from '../src/matrix.js';
import {
  clipToSize,
  containsRect,
  inflate,
  intersect,
  roundOut,
  union,
} from '../src/rect.js';
import type { Matrix } from '../src/types.js';

function expectClose(actual: Matrix, expected: Matrix) {
  expect(Array.from(actual)).toHaveLength(16);
  for (let i = 0; i < 16; i++) {
    expect(actual[i]).toBeCloseTo(expected[i], 9);
  }
}

const rotate = (degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return resolveMatrix({
    a: Math.cos(angle),
    b: Math.sin(angle),
    c: -Math.sin(angle),
    d: Math.cos(angle),
  });
};

describe('resolveMatrix', () => {
  it('defaults to identity', () => {
    expect(Array.from(resolveMatrix())).toEqual(Array.from(IDENTITY));
    expect(Array.from(resolveMatrix({}))).toEqual(Array.from(IDENTITY));
  });

  it('lays out the 2D members like DOMMatrix.toFloat64Array', () => {
    expect(
      Array.from(resolveMatrix({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 })),
    ).toEqual([1, 2, 0, 0, 3, 4, 0, 0, 0, 0, 1, 0, 5, 6, 0, 1]);
  });

  it('lays out the 4x4 members column major', () => {
    const init = {
      m11: 1,
      m12: 2,
      m13: 3,
      m14: 4,
      m21: 5,
      m22: 6,
      m23: 7,
      m24: 8,
      m31: 9,
      m32: 10,
      m33: 11,
      m34: 12,
      m41: 13,
      m42: 14,
      m43: 15,
      m44: 16,
    };
    expect(Array.from(resolveMatrix(init))).toEqual(
      Array.from({ length: 16 }, (_, i) => i + 1),
    );
  });

  it('accepts an alias and its member when they agree', () => {
    expect(resolveMatrix({ a: 2, m11: 2 })[0]).toBe(2);
  });

  it('throws when an alias and its member disagree', () => {
    expect(() => resolveMatrix({ a: 2, m11: 3 })).toThrow(TypeError);
  });

  it('throws on a member that is not finite', () => {
    expect(() => resolveMatrix({ e: NaN })).toThrow(TypeError);
    expect(() => resolveMatrix({ m44: Infinity })).toThrow(TypeError);
  });

  it('does not keep a reference to its input', () => {
    const init = { e: 5 };
    const matrix = resolveMatrix(init);
    init.e = 7;
    expect(matrix[12]).toBe(5);
  });
});

describe('multiply', () => {
  it('applies the right hand side first', () => {
    const translate = resolveMatrix({ e: 10, f: 20 });
    const scale = resolveMatrix({ a: 2, d: 3 });
    expect(mapPoint(multiply(translate, scale), { x: 1, y: 1 })).toEqual({
      x: 12,
      y: 23,
    });
    expect(mapPoint(multiply(scale, translate), { x: 1, y: 1 })).toEqual({
      x: 22,
      y: 63,
    });
  });

  it('keeps affine matrices exactly affine', () => {
    const product = multiply(rotate(33), resolveMatrix({ a: 1.7, e: 0.3 }));
    expect(isAffine2D(product)).toBe(true);
  });
});

describe('invert', () => {
  it('inverts an affine matrix and stays exactly affine', () => {
    const matrix = multiply(
      resolveMatrix({ e: 13.5, f: -7 }),
      multiply(rotate(37), resolveMatrix({ a: 49, d: 0.3 })),
    );
    const inverse = invert(matrix)!;
    expect(isAffine2D(inverse)).toBe(true);
    expectClose(multiply(matrix, inverse), IDENTITY);
    expectClose(multiply(inverse, matrix), IDENTITY);
  });

  it('inverts a projective matrix', () => {
    const matrix = resolveMatrix({
      m11: 1.2,
      m12: 0.1,
      m14: 0.001,
      m21: -0.3,
      m22: 0.9,
      m24: 0.002,
      m31: 0.5,
      m33: 2,
      m34: 0.1,
      m41: 30,
      m42: 40,
      m43: 5,
    });
    expect(isAffine2D(matrix)).toBe(false);
    const inverse = invert(matrix)!;
    expectClose(multiply(matrix, inverse), IDENTITY);
    expectClose(multiply(inverse, matrix), IDENTITY);
  });

  it('returns null for a singular matrix', () => {
    expect(invert(resolveMatrix({ a: 0 }))).toBeNull();
    expect(invert(resolveMatrix({ a: 1, b: 2, c: 2, d: 4 }))).toBeNull();
    expect(invert(resolveMatrix({ m33: 0 }))).toBeNull();
    // the same with perspective that keeps the columns apart
    expect(
      invert(resolveMatrix({ m33: 0, m34: 1, m43: 1, m44: 0 })),
    ).not.toBeNull();
  });
});

describe('predicates', () => {
  it('isAffine2D', () => {
    expect(isAffine2D(IDENTITY)).toBe(true);
    expect(isAffine2D(rotate(10))).toBe(true);
    expect(isAffine2D(resolveMatrix({ m14: 0.001 }))).toBe(false);
    expect(isAffine2D(resolveMatrix({ m33: 2 }))).toBe(false);
    expect(isAffine2D(resolveMatrix({ m43: 5 }))).toBe(false);
  });

  it('isIntegerTranslation', () => {
    expect(isIntegerTranslation(IDENTITY)).toBe(true);
    expect(isIntegerTranslation(resolveMatrix({ e: -3, f: 8 }))).toBe(true);
    expect(isIntegerTranslation(resolveMatrix({ e: 0.5 }))).toBe(false);
    expect(isIntegerTranslation(resolveMatrix({ a: 2 }))).toBe(false);
    expect(isIntegerTranslation(resolveMatrix({ b: 0.1 }))).toBe(false);
  });

  it('matrixEquals', () => {
    expect(
      matrixEquals(resolveMatrix({ e: 1 }), resolveMatrix({ m41: 1 })),
    ).toBe(true);
    expect(matrixEquals(resolveMatrix({ e: 1 }), IDENTITY)).toBe(false);
  });
});

describe('mapping', () => {
  it('maps a point through perspective', () => {
    // w = 1 + 0.01 × x
    const matrix = resolveMatrix({ m14: 0.01 });
    expect(mapPoint(matrix, { x: 100, y: 50 })).toEqual({ x: 50, y: 25 });
    expect(mapPoint(matrix, { x: -100, y: 0 })).toBeNull();
  });

  it('maps a rect to its bounds', () => {
    expect(
      mapRect(resolveMatrix({ a: 2, d: 3, e: 10, f: 20 }), {
        x: 1,
        y: 2,
        width: 3,
        height: 4,
      }),
    ).toEqual({ x: 12, y: 26, width: 6, height: 12 });

    const rotated = mapRect(rotate(90), { x: 0, y: 0, width: 10, height: 20 });
    expect(rotated.x).toBeCloseTo(-20);
    expect(rotated.y).toBeCloseTo(0);
    expect(rotated.width).toBeCloseTo(20);
    expect(rotated.height).toBeCloseTo(10);
  });

  it('maps a rect that crosses the eye to something that covers any layer', () => {
    const rect = mapRect(resolveMatrix({ m14: 0.01 }), {
      x: -200,
      y: 0,
      width: 400,
      height: 10,
    });
    expect(clipToSize(rect, 4096, 4096)).toEqual({
      x: 0,
      y: 0,
      width: 4096,
      height: 4096,
    });
  });

  it('maxScale', () => {
    expect(maxScale(IDENTITY)).toBeCloseTo(1);
    expect(maxScale(resolveMatrix({ a: 2, d: 5 }))).toBeCloseTo(5);
    expect(maxScale(multiply(rotate(30), resolveMatrix({ a: 3 })))).toBeCloseTo(
      3,
    );
    // a shear stretches the diagonal
    expect(maxScale(resolveMatrix({ c: 1 }))).toBeCloseTo(
      (1 + Math.sqrt(5)) / 2,
    );
  });
});

describe('rect', () => {
  const a = { x: 0, y: 0, width: 10, height: 10 };
  const b = { x: 5, y: 6, width: 10, height: 10 };

  it('union', () => {
    expect(union(a, b)).toEqual({ x: 0, y: 0, width: 15, height: 16 });
    expect(union(a, null)).toBe(a);
    expect(union(null, b)).toBe(b);
    expect(union(null, null)).toBeNull();
    expect(union(a, { x: 100, y: 100, width: 0, height: 5 })).toBe(a);
    expect(union({ x: 100, y: 100, width: 0, height: 5 }, null)).toBeNull();
  });

  it('intersect', () => {
    expect(intersect(a, b)).toEqual({ x: 5, y: 6, width: 5, height: 4 });
    expect(intersect(a, { x: 10, y: 0, width: 5, height: 5 })).toBeNull();
  });

  it('roundOut', () => {
    expect(roundOut({ x: 0.2, y: -0.2, width: 1.1, height: 0.1 })).toEqual({
      x: 0,
      y: -1,
      width: 2,
      height: 1,
    });
    expect(roundOut(a)).toEqual(a);
  });

  it('inflate', () => {
    expect(inflate(a, 2)).toEqual({ x: -2, y: -2, width: 14, height: 14 });
  });

  it('clipToSize', () => {
    expect(
      clipToSize({ x: -5.5, y: 2.5, width: 10, height: 100 }, 8, 8),
    ).toEqual({ x: 0, y: 2, width: 5, height: 6 });
    expect(clipToSize({ x: 8, y: 0, width: 4, height: 4 }, 8, 8)).toBeNull();
    expect(clipToSize({ x: 1, y: 1, width: 0, height: 4 }, 8, 8)).toBeNull();
  });

  it('containsRect', () => {
    expect(containsRect(a, { x: 1, y: 1, width: 9, height: 9 })).toBe(true);
    expect(containsRect(a, b)).toBe(false);
  });
});
