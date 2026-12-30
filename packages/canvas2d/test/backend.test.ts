import {
  createCompositor,
  type Backend,
  type Compositor,
  type Layer,
  type LayerFormat,
  type Rect,
} from '@erase2d/core';
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createCanvas2DBackend,
  type Canvas,
  type Canvas2DTexture,
} from '../index.js';

type RGBA = [number, number, number, number];

const RED: RGBA = [255, 0, 0, 255];
const BLUE: RGBA = [0, 0, 255, 255];
const CLEAR: RGBA = [0, 0, 0, 0];

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

let created: Canvas[];
let backend: Backend<Canvas2DTexture>;
let compositor: Compositor<Canvas2DTexture>;

beforeEach(() => {
  created = [];
  backend = createCanvas2DBackend({
    createCanvas(width, height) {
      const canvas = createCanvas(width, height) as unknown as Canvas;
      created.push(canvas);
      return canvas;
    },
  });
  compositor = createCompositor(backend);
});

const layer = (format: LayerFormat = 'rgba', width = 64, height = 48) =>
  compositor.createLayer({ width, height, format });

const ctxOf = (target: Layer<Canvas2DTexture>) =>
  (target.texture as Canvas).getContext('2d') as unknown as SKRSContext2D;

/** Fills a rect of a layer the way a host would: with the canvas api, then invalidate. */
function fill(
  target: Layer<Canvas2DTexture>,
  style: string,
  { x, y, width, height }: Rect = rect(0, 0, target.width, target.height),
) {
  const ctx = ctxOf(target);
  ctx.fillStyle = style;
  ctx.fillRect(x, y, width, height);
  target.invalidate({ x, y, width, height });
}

function pixel(target: Layer<Canvas2DTexture>, x: number, y: number): RGBA {
  return Array.from(ctxOf(target).getImageData(x, y, 1, 1).data) as RGBA;
}

const alpha = (target: Layer<Canvas2DTexture>, x: number, y: number) =>
  pixel(target, x, y)[3];

/** every byte of a layer */
const bytes = (target: Layer<Canvas2DTexture>) =>
  Array.from(
    ctxOf(target).getImageData(0, 0, target.width, target.height).data,
  );

describe('erase', () => {
  it('removes what a mask covers', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    fill(content, 'red');
    fill(mask, 'black', rect(10, 10, 20, 20));

    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(0, 0, 64, 48),
    );
    expect(pixel(out, 9, 9)).toEqual(RED);
    expect(pixel(out, 10, 10)).toEqual(CLEAR);
    expect(pixel(out, 29, 29)).toEqual(CLEAR);
    expect(pixel(out, 30, 30)).toEqual(RED);
    // the inputs are left alone
    expect(pixel(content, 15, 15)).toEqual(RED);
    expect(alpha(mask, 15, 15)).toBe(255);
  });

  it('erases in proportion to the alpha of the mask', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    fill(content, 'red');
    fill(mask, 'rgba(0, 0, 0, 0.5)', rect(0, 0, 32, 48));
    compositor.erase(content, [{ layer: mask }], out);
    expect(alpha(out, 5, 5)).toBeGreaterThanOrEqual(126);
    expect(alpha(out, 5, 5)).toBeLessThanOrEqual(129);
    expect(alpha(out, 40, 5)).toBe(255);
  });

  it('resamples content and mask through their transforms', () => {
    const content = layer('rgba', 20, 20);
    // half the resolution of the output
    const mask = layer('alpha', 16, 12);
    const out = layer();
    content.setTransform({ e: 20, f: 10 });
    mask.setTransform({ a: 4, d: 4 });
    fill(content, 'red');
    // covers 24..32 × 12..20 of the output
    fill(mask, 'black', rect(6, 3, 2, 2));
    compositor.erase(content, [{ layer: mask }], out);

    // outside of the content
    expect(pixel(out, 10, 15)).toEqual(CLEAR);
    expect(pixel(out, 45, 15)).toEqual(CLEAR);
    // content
    expect(pixel(out, 21, 11)).toEqual(RED);
    expect(pixel(out, 36, 25)).toEqual(RED);
    // erased: magnifying the mask softens its edge, the middle is gone
    expect(pixel(out, 27, 15)).toEqual(CLEAR);
    expect(pixel(out, 29, 17)).toEqual(CLEAR);
    expect(alpha(out, 31, 15)).toBeGreaterThan(0);
    expect(alpha(out, 31, 15)).toBeLessThan(255);
  });

  it('follows the output when it moves', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    fill(content, 'red');
    fill(mask, 'black', rect(10, 10, 10, 10));
    out.setTransform({ e: 5, f: 5 });
    compositor.erase(content, [{ layer: mask }], out);
    expect(pixel(out, 5, 5)).toEqual(CLEAR);
    expect(pixel(out, 14, 14)).toEqual(CLEAR);
    expect(pixel(out, 15, 15)).toEqual(RED);
    expect(pixel(out, 4, 4)).toEqual(RED);
  });

  it('matches a full recompute after partial updates', () => {
    const content = layer();
    const mask = layer('alpha', 32, 24);
    const out = layer();
    mask.setTransform({ a: 2.2, b: 0.3, c: -0.2, d: 2.1, e: 3.5, f: -2.25 });
    fill(content, 'red');
    fill(content, 'blue', rect(20, 0, 10, 48));
    compositor.erase(content, [{ layer: mask }], out);

    fill(mask, 'black', rect(3, 4, 5, 6));
    expect(compositor.erase(content, [{ layer: mask }], out)).not.toEqual(
      rect(0, 0, 64, 48),
    );
    fill(mask, 'rgba(0, 0, 0, 0.4)', rect(12, 9, 7, 3));
    fill(content, 'green', rect(30, 20, 9, 9));
    compositor.erase(content, [{ layer: mask }], out);

    const reference = layer();
    compositor.erase(content, [{ layer: mask }], reference);
    expect(bytes(out)).toEqual(bytes(reference));
  });

  it('changes nothing outside of the region', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    fill(content, 'red');
    fill(mask, 'black', rect(0, 0, 64, 24));
    fill(out, 'blue');
    const identity = compositor.createLayer({
      width: 1,
      height: 1,
      format: 'rgba',
    }).transform;

    backend.erase(content, identity, mask, identity, out, rect(8, 16, 16, 16));
    expect(pixel(out, 7, 20)).toEqual(BLUE);
    expect(pixel(out, 24, 20)).toEqual(BLUE);
    expect(pixel(out, 10, 15)).toEqual(BLUE);
    expect(pixel(out, 10, 32)).toEqual(BLUE);
    // erased, and what was there before is gone
    expect(pixel(out, 10, 16)).toEqual(CLEAR);
    expect(pixel(out, 10, 23)).toEqual(CLEAR);
    expect(pixel(out, 10, 24)).toEqual(RED);
    expect(pixel(out, 23, 31)).toEqual(RED);
  });

  it('folds masks: a stroke that subtracts restores what was erased', () => {
    const content = layer();
    const committed = layer('alpha');
    const stroke = layer('alpha');
    const out = layer();
    fill(content, 'red');
    fill(committed, 'black', rect(0, 0, 32, 48));
    fill(stroke, 'black', rect(8, 8, 8, 8));

    compositor.erase(
      content,
      [{ layer: committed }, { layer: stroke, op: 'subtract' }],
      out,
    );
    expect(pixel(out, 4, 4)).toEqual(CLEAR);
    expect(pixel(out, 10, 10)).toEqual(RED);
    expect(pixel(out, 40, 10)).toEqual(RED);

    // the same stroke erases when it adds, and a translucent brush erases in part
    compositor.erase(
      content,
      [{ layer: committed }, { layer: stroke, opacity: 0.5 }],
      out,
    );
    expect(pixel(out, 10, 10)).toEqual(CLEAR);
    fill(stroke, 'black', rect(40, 8, 8, 8));
    expect(
      compositor.erase(
        content,
        [{ layer: committed }, { layer: stroke, opacity: 0.5 }],
        out,
      ),
    ).toEqual(rect(40, 8, 8, 8));
    expect(alpha(out, 44, 12)).toBeGreaterThanOrEqual(126);
    expect(alpha(out, 44, 12)).toBeLessThanOrEqual(129);
    expect(pixel(out, 50, 12)).toEqual(RED);
  });

  it('leaves the state of a canvas of the host as it was', () => {
    const canvas = createCanvas(64, 48);
    const ctx = canvas.getContext('2d');
    const out = compositor.wrapLayer(canvas as unknown as Canvas, {
      width: 64,
      height: 48,
      format: 'rgba',
    });
    const content = layer();
    const mask = layer('alpha');
    fill(content, 'red');
    fill(mask, 'black', rect(10, 10, 20, 20));

    ctx.setTransform(2, 0, 0, 2, 30, 30);
    ctx.globalAlpha = 0.25;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.shadowColor = 'blue';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 12;
    ctx.imageSmoothingEnabled = false;

    compositor.erase(content, [{ layer: mask }], out);
    expect(pixel(out, 9, 9)).toEqual(RED);
    expect(pixel(out, 10, 10)).toEqual(CLEAR);
    expect(pixel(out, 63, 47)).toEqual(RED);

    expect(ctx.getTransform()).toMatchObject({ a: 2, d: 2, e: 30, f: 30 });
    expect(ctx.globalAlpha).toBe(0.25);
    expect(ctx.globalCompositeOperation).toBe('destination-over');
    expect(ctx.shadowBlur).toBe(8);
    expect(ctx.shadowOffsetX).toBe(12);
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it('reads content that is not a canvas and refuses to write to it', async () => {
    const source = createCanvas(64, 48);
    const sourceCtx = source.getContext('2d');
    sourceCtx.fillStyle = 'red';
    sourceCtx.fillRect(0, 0, 64, 48);
    const image = await loadImage(source.toBuffer('image/png'));
    const content = compositor.wrapLayer(image as unknown as Canvas2DTexture, {
      width: 64,
      height: 48,
      format: 'rgba',
    });
    const mask = layer('alpha');
    const out = layer();
    fill(mask, 'black', rect(0, 0, 10, 10));

    compositor.erase(content, [{ layer: mask }], out);
    expect(pixel(out, 5, 5)).toEqual(CLEAR);
    expect(pixel(out, 20, 20)).toEqual(RED);
    expect(await compositor.isEmpty(content)).toBe(false);
    expect((await compositor.read(content, rect(0, 0, 1, 1))).data).toEqual(
      new Uint8ClampedArray(RED),
    );

    expect(() => compositor.erase(out, [], content)).toThrow(TypeError);
    expect(() => compositor.clear(content)).toThrow(/canvas/);
  });
});

describe('stamp and clear', () => {
  it('add accumulates coverage', () => {
    const stroke = layer('alpha');
    const mask = layer('alpha');
    fill(stroke, 'rgba(0, 0, 0, 0.5)', rect(0, 0, 32, 48));

    compositor.stamp(stroke, mask, 'add');
    expect(alpha(mask, 5, 5)).toBeGreaterThanOrEqual(126);
    expect(alpha(mask, 5, 5)).toBeLessThanOrEqual(129);
    compositor.stamp(stroke, mask, 'add');
    // 0.5 + 0.5 × (1 − 0.5)
    expect(alpha(mask, 5, 5)).toBeGreaterThanOrEqual(189);
    expect(alpha(mask, 5, 5)).toBeLessThanOrEqual(193);
    expect(alpha(mask, 40, 5)).toBe(0);
  });

  it('subtract removes coverage', () => {
    const stroke = layer('alpha');
    const mask = layer('alpha');
    fill(mask, 'black');
    fill(stroke, 'black', rect(0, 0, 16, 48));
    fill(stroke, 'rgba(0, 0, 0, 0.5)', rect(16, 0, 16, 48));

    compositor.stamp(stroke, mask, 'subtract');
    expect(alpha(mask, 5, 5)).toBe(0);
    expect(alpha(mask, 20, 5)).toBeGreaterThanOrEqual(126);
    expect(alpha(mask, 20, 5)).toBeLessThanOrEqual(129);
    expect(alpha(mask, 40, 5)).toBe(255);
  });

  it('copy replaces the destination where the source lands', () => {
    const src = layer('rgba', 16, 16);
    const dst = layer();
    src.setTransform({ e: 8, f: 8 });
    fill(dst, 'blue');
    fill(src, 'red', rect(0, 0, 8, 16));

    expect(compositor.stamp(src, dst, 'copy')).toEqual(rect(8, 8, 16, 16));
    expect(pixel(dst, 10, 10)).toEqual(RED);
    // transparent pixels of the source are copied as well
    expect(pixel(dst, 20, 10)).toEqual(CLEAR);
    expect(pixel(dst, 7, 10)).toEqual(BLUE);
    expect(pixel(dst, 24, 24)).toEqual(BLUE);
  });

  it('stamps a part of the source', () => {
    const stroke = layer('alpha');
    const mask = layer('alpha');
    fill(stroke, 'black');
    expect(compositor.stamp(stroke, mask, 'add', rect(4, 4, 8, 8))).toEqual(
      rect(4, 4, 8, 8),
    );
    expect(alpha(mask, 3, 3)).toBe(0);
    expect(alpha(mask, 4, 4)).toBe(255);
    expect(alpha(mask, 11, 11)).toBe(255);
    expect(alpha(mask, 12, 12)).toBe(0);
  });

  it('snapshots and restores a mask for undo', () => {
    const mask = layer('alpha');
    const snapshot = layer('alpha');
    fill(mask, 'black', rect(0, 0, 10, 10));
    compositor.stamp(mask, snapshot, 'copy');
    fill(mask, 'black', rect(20, 20, 10, 10));
    compositor.stamp(snapshot, mask, 'copy');
    expect(alpha(mask, 5, 5)).toBe(255);
    expect(alpha(mask, 25, 25)).toBe(0);
  });

  it('clears a rect', () => {
    const mask = layer('alpha');
    fill(mask, 'black');
    ctxOf(mask).setTransform(3, 0, 0, 3, 7, 7);
    compositor.clear(mask, rect(10, 10, 5, 5));
    expect(alpha(mask, 9, 9)).toBe(255);
    expect(alpha(mask, 10, 10)).toBe(0);
    expect(alpha(mask, 14, 14)).toBe(0);
    expect(alpha(mask, 15, 15)).toBe(255);
    compositor.clear(mask);
    expect(alpha(mask, 0, 0)).toBe(0);
    expect(alpha(mask, 63, 47)).toBe(0);
  });
});

describe('queries', () => {
  it('samples alpha at a point', async () => {
    const mask = layer('alpha');
    fill(mask, 'black', rect(10, 10, 4, 4));
    fill(mask, 'rgba(0, 0, 0, 0.5)', rect(30, 30, 1, 1));
    const result = await compositor.hitTest([
      { layer: mask, point: { x: 10.5, y: 10.5 } },
      { layer: mask, point: { x: 9.5, y: 10.5 } },
      { layer: mask, point: { x: 13.9, y: 13.9 } },
      { layer: mask, point: { x: 14, y: 14 } },
      { layer: mask, point: { x: 30.5, y: 30.5 } },
      { layer: mask, point: { x: 63.5, y: 47.5 } },
    ]);
    expect(result.slice(0, 4)).toEqual([1, 0, 1, 0]);
    expect(result[4]).toBeCloseTo(0.5, 1);
    expect(result[5]).toBe(0);
  });

  it('samples the highest alpha within a radius', async () => {
    const mask = layer('alpha');
    fill(mask, 'black', rect(20, 20, 1, 1));
    expect(
      await compositor.hitTest([
        { layer: mask, point: { x: 18, y: 20.5 }, radius: 2 },
        { layer: mask, point: { x: 18, y: 20.5 }, radius: 1.9 },
        // the corner of a square is further than its side
        { layer: mask, point: { x: 18, y: 18 }, radius: 2.5 },
        { layer: mask, point: { x: 18, y: 18 }, radius: 3 },
        // reaches in from outside of the layer
        { layer: mask, point: { x: -1, y: 20.5 }, radius: 21 },
        { layer: mask, point: { x: -1, y: 20.5 }, radius: 20 },
      ]),
    ).toEqual([1, 0, 0, 1, 1, 0]);
  });

  it('samples through the transform of a layer', async () => {
    const mask = layer('alpha');
    mask.setTransform({ a: 2, d: 2, e: 100, f: 200 });
    fill(mask, 'black', rect(20, 20, 1, 1));
    expect(
      await compositor.hitTest([
        { layer: mask, point: { x: 141, y: 241 } },
        { layer: mask, point: { x: 139, y: 241 } },
        { layer: mask, point: { x: 135, y: 241 }, radius: 5 },
        { layer: mask, point: { x: 135, y: 241 }, radius: 4 },
      ]),
    ).toEqual([1, 0, 1, 0]);
  });

  it('reads many queries of several layers back at once', async () => {
    const wide = layer('alpha', 1200, 4);
    const mask = layer('alpha');
    fill(wide, 'black', rect(0, 0, 600, 4));
    fill(mask, 'black', rect(0, 0, 32, 48));
    const queries = Array.from({ length: 300 }, (_, i) =>
      i % 2
        ? { layer: wide, point: { x: i * 4 + 0.5, y: 1 }, radius: 3 }
        : { layer: mask, point: { x: (i % 64) + 0.5, y: 10 }, radius: 6 },
    );
    const expected = queries.map((_, i) =>
      i % 2 ? (i * 4 - 3 < 600 ? 1 : 0) : (i % 64) - 6 < 32 ? 1 : 0,
    );
    expect(await compositor.hitTest(queries)).toEqual(expected);
    // a patch that is wider than a row of the read back canvas
    expect(
      await compositor.hitTest([
        { layer: wide, point: { x: 1199, y: 2 }, radius: 598 },
        { layer: wide, point: { x: 1199, y: 2 }, radius: 600 },
      ]),
    ).toEqual([0, 1]);
  });

  it('isEmpty', async () => {
    const erased = layer('rgba', 600, 300);
    expect(await compositor.isEmpty(erased)).toBe(true);
    // in the last tile
    fill(erased, 'rgba(255, 0, 0, 0.1)', rect(599, 299, 1, 1));
    expect(await compositor.isEmpty(erased)).toBe(false);
    expect(await compositor.isEmpty(erased, { threshold: 0.2 })).toBe(true);
    expect(
      await compositor.isEmpty(erased, { rect: rect(0, 0, 599, 300) }),
    ).toBe(true);
    expect(
      await compositor.isEmpty(erased, { rect: rect(590, 290, 100, 100) }),
    ).toBe(false);
  });

  it('reads and writes pixels with straight alpha', async () => {
    const content = layer();
    const data = new Uint8ClampedArray(3 * 2 * 4);
    data.set([255, 0, 0, 255], 0);
    data.set([0, 255, 0, 128], 4);
    data.set([0, 0, 255, 255], 20);
    compositor.write(
      content,
      { width: 3, height: 2, format: 'rgba', data },
      {
        x: 60,
        y: 40,
      },
    );
    expect(pixel(content, 60, 40)).toEqual(RED);
    expect(pixel(content, 62, 41)).toEqual(BLUE);
    expect(pixel(content, 59, 40)).toEqual(CLEAR);

    const read = await compositor.read(content, rect(60, 40, 3, 2));
    expect(read).toMatchObject({ width: 3, height: 2, format: 'rgba' });
    expect(Array.from(read.data.slice(0, 4))).toEqual(RED);
    expect(read.data[4 + 1]).toBeGreaterThanOrEqual(253);
    expect(read.data[4 + 3]).toBe(128);
    expect(Array.from(read.data.slice(8, 20))).toEqual(new Array(12).fill(0));
    expect(Array.from(read.data.slice(20))).toEqual(BLUE);
  });

  it('packs an alpha layer to a byte per pixel', async () => {
    const mask = layer('alpha');
    const copy = layer('alpha');
    fill(mask, 'black', rect(1, 0, 1, 2));
    fill(mask, 'rgba(0, 0, 0, 0.5)', rect(2, 0, 1, 1));
    const read = await compositor.read(mask, rect(0, 0, 4, 2));
    expect(read.format).toBe('alpha');
    expect(read.data).toHaveLength(8);
    expect(Array.from(read.data.slice(0, 2))).toEqual([0, 255]);
    expect(read.data[2]).toBeGreaterThanOrEqual(126);
    expect(read.data[2]).toBeLessThanOrEqual(129);
    expect(Array.from(read.data.slice(3))).toEqual([0, 0, 255, 0, 0]);

    // round trip, for persistence
    compositor.write(copy, await compositor.read(mask));
    expect(bytes(copy).filter((_, i) => i % 4 === 3)).toEqual(
      bytes(mask).filter((_, i) => i % 4 === 3),
    );
  });

  it('reads back more than the shared canvas holds', async () => {
    const big = layer('alpha', 1100, 1000);
    fill(big, 'black', rect(1099, 999, 1, 1));
    const read = await compositor.read(big);
    expect(read.data).toHaveLength(1100 * 1000);
    expect(read.data[read.data.length - 1]).toBe(255);
    expect(read.data[0]).toBe(0);
  });
});

describe('lifecycle', () => {
  it('allocates through createCanvas and frees the backing store', () => {
    const mask = layer('alpha', 30, 20);
    expect(created).toHaveLength(1);
    expect(mask.texture).toBe(created[0]);
    expect(created[0]).toMatchObject({ width: 30, height: 20 });
    mask.dispose();
    expect(created[0]).toMatchObject({ width: 0, height: 0 });
  });

  it('leaves a canvas of the host alone', () => {
    const canvas = createCanvas(8, 8) as unknown as Canvas;
    backend.destroyTexture(canvas);
    expect(canvas.width).toBe(8);
  });

  it('frees everything on dispose', async () => {
    const mask = layer('alpha');
    await compositor.isEmpty(mask);
    expect(created).toHaveLength(2);
    backend.dispose();
    expect(created.map(({ width }) => width)).toEqual([0, 0]);
  });

  it('can not resample through a projective matrix', () => {
    expect(backend.projective).toBe(false);
  });

  it('reports a restored context of a canvas it allocated', () => {
    const events = new Map<object, () => void>();
    const watched = createCanvas2DBackend({
      createCanvas(width, height) {
        const canvas = createCanvas(width, height) as unknown as Canvas;
        Object.assign(canvas, {
          addEventListener: (type: string, listener: () => void) =>
            type === 'contextrestored' && events.set(canvas, listener),
          removeEventListener: () => events.delete(canvas),
        });
        return canvas;
      },
    });
    let lost = 0;
    const off = watched.onLost(() => lost++);
    const kept = watched.createTexture(4, 4, 'rgba');
    const dropped = watched.createTexture(4, 4, 'rgba');
    watched.destroyTexture(dropped);
    expect([...events.keys()]).toEqual([kept]);
    events.get(kept)!();
    expect(lost).toBe(1);
    off();
    events.get(kept)!();
    expect(lost).toBe(1);
  });
});
