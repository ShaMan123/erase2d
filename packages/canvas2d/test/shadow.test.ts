import {
  createCompositor,
  type Compositor,
  type Layer,
  type Rect,
} from '@erase2d/core';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createCanvas2DBackend,
  shadow,
  type Canvas,
  type Canvas2DTexture,
} from '../index.js';

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

let compositor: Compositor<Canvas2DTexture>;

beforeEach(() => {
  compositor = createCompositor(
    createCanvas2DBackend({
      createCanvas: (width, height) =>
        createCanvas(width, height) as unknown as Canvas,
    }),
  );
});

const layer = (width = 64, height = 48) =>
  compositor.createLayer({ width, height, format: 'rgba' });

const ctxOf = (target: Layer<Canvas2DTexture>) =>
  (target.texture as Canvas).getContext('2d') as unknown as SKRSContext2D;

function fill(target: Layer<Canvas2DTexture>, style: string, area: Rect) {
  const ctx = ctxOf(target);
  ctx.fillStyle = style;
  ctx.fillRect(area.x, area.y, area.width, area.height);
  target.invalidate(area);
}

const pixel = (target: Layer<Canvas2DTexture>, x: number, y: number) =>
  Array.from(ctxOf(target).getImageData(x, y, 1, 1).data);

const bytes = (target: Layer<Canvas2DTexture>) =>
  Array.from(
    ctxOf(target).getImageData(0, 0, target.width, target.height).data,
  );

describe('shadow', () => {
  it('draws the shadow without what casts it', () => {
    const erased = layer();
    const out = layer();
    fill(erased, 'red', rect(20, 10, 10, 10));
    const effect = shadow({
      offset: { x: 15, y: 20 },
      sigma: 0,
      color: [0, 0, 1, 1],
    });

    expect(compositor.apply(effect, [erased], out)).toEqual(rect(0, 0, 64, 48));
    // where the object is
    expect(pixel(out, 25, 15)).toEqual([0, 0, 0, 0]);
    // where its shadow falls
    expect(pixel(out, 35, 30)).toEqual([0, 0, 255, 255]);
    expect(pixel(out, 44, 39)).toEqual([0, 0, 255, 255]);
    expect(pixel(out, 34, 30)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 45, 40)).toEqual([0, 0, 0, 0]);
  });

  it('blurs by sigma and takes the alpha of its color', () => {
    const erased = layer();
    const out = layer();
    fill(erased, 'red', rect(22, 14, 20, 20));
    compositor.apply(
      shadow({ offset: { x: 0, y: 0 }, sigma: 2, color: [0, 0, 0, 0.5] }),
      [erased],
      out,
    );
    const alpha = (x: number, y: number) => pixel(out, x, y)[3];
    // the middle is at the alpha of the color
    expect(alpha(32, 24)).toBeGreaterThanOrEqual(125);
    expect(alpha(32, 24)).toBeLessThanOrEqual(129);
    // an edge is half way
    expect(alpha(22, 24)).toBeGreaterThan(40);
    expect(alpha(22, 24)).toBeLessThan(90);
    // it fades out within 3 sigma
    expect(alpha(19, 24)).toBeGreaterThan(0);
    expect(alpha(19, 24)).toBeLessThan(alpha(21, 24));
    expect(alpha(14, 24)).toBe(0);
  });

  it('follows what is left of an object while it is erased', () => {
    const content = layer();
    const mask = compositor.createLayer({
      width: 64,
      height: 48,
      format: 'alpha',
    });
    const erased = layer();
    const out = layer();
    const reference = layer();
    fill(content, 'red', rect(10, 8, 30, 24));
    const effect = shadow({
      offset: { x: 6, y: -3 },
      sigma: 1.5,
      color: [0, 0, 0, 1],
    });
    const run = () => {
      compositor.erase(content, [{ layer: mask }], erased);
      return compositor.apply(effect, [erased], out);
    };
    run();
    expect(pixel(out, 31, 17)[3]).toBe(255);

    // a stroke through the middle
    fill(mask, 'black', rect(20, 16, 10, 8));
    const region = run()!;
    // the hole, moved by the offset and grown by the blur
    expect(region).toEqual(rect(21, 8, 20, 18));
    expect(pixel(out, 31, 17)[3]).toBe(0);
    expect(run()).toBeNull();

    fill(mask, 'rgba(0, 0, 0, 0.5)', rect(12, 10, 3, 3));
    run();

    // a partial update is the same as a full one
    compositor.apply(effect, [erased], reference);
    expect(bytes(out)).toEqual(bytes(reference));
  });

  it('resamples its input through the transforms', () => {
    const erased = layer(16, 12);
    const out = layer();
    erased.setTransform({ a: 2, d: 2, e: 20, f: 10 });
    fill(erased, 'red', rect(4, 2, 4, 4));
    compositor.apply(
      shadow({ offset: { x: 3, y: 3 }, sigma: 0, color: [0, 1, 0, 1] }),
      [erased],
      out,
    );
    // The object covers 28..36 × 14..22, the shadow 31..39 × 17..25.
    // Magnifying softens the edge by a pixel on each side.
    expect(pixel(out, 33, 19)).toEqual([0, 255, 0, 255]);
    expect(pixel(out, 37, 23)).toEqual([0, 255, 0, 255]);
    expect(pixel(out, 29, 15)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 41, 27)).toEqual([0, 0, 0, 0]);
  });

  it('composites the shadows of several inputs', () => {
    const a = layer();
    const b = layer();
    const out = layer();
    fill(a, 'red', rect(4, 4, 8, 8));
    fill(b, 'red', rect(40, 30, 8, 8));
    compositor.apply(
      shadow({ offset: { x: 2, y: 2 }, sigma: 0, color: [0, 0, 0, 1] }),
      [a, b],
      out,
    );
    expect(pixel(out, 8, 8)[3]).toBe(255);
    expect(pixel(out, 44, 34)[3]).toBe(255);
    expect(pixel(out, 30, 20)[3]).toBe(0);
  });

  it('needs a canvas to draw to', () => {
    const erased = layer();
    const out = compositor.wrapLayer({} as Canvas2DTexture, {
      width: 4,
      height: 4,
      format: 'rgba',
    });
    expect(() =>
      compositor.apply(
        shadow({ offset: { x: 0, y: 0 }, sigma: 0, color: [0, 0, 0, 1] }),
        [erased],
        out,
      ),
    ).toThrow(TypeError);
  });
});
