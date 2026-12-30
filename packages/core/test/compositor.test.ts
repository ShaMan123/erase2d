import { beforeEach, describe, expect, it } from 'vitest';
import { createCompositor } from '../src/compositor.js';
import { IDENTITY, resolveMatrix } from '../src/matrix.js';
import type {
  Backend,
  Compositor,
  Effect,
  LayerFormat,
  Matrix,
  Pixels,
  Rect,
  Surface,
} from '../src/types.js';

interface Texture {
  id: number;
  format: LayerFormat;
}

type Call =
  | { fn: 'createTexture'; texture: Texture; width: number; height: number }
  | { fn: 'destroyTexture'; texture: Texture }
  | { fn: 'clear'; dst: Texture; region: Rect }
  | {
      fn: 'composite';
      src: Texture;
      dst: Texture;
      op: string;
      matrix: number[];
      region: Rect;
      opacity: number;
    }
  | {
      fn: 'erase';
      content: Texture;
      contentToOut: number[];
      mask: Texture;
      maskToOut: number[];
      out: Texture;
      region: Rect;
    }
  | {
      fn: 'sample';
      queries: { surface: Texture; x: number; y: number; radius: number }[];
    }
  | { fn: 'isEmpty'; surface: Texture; region: Rect; threshold: number }
  | { fn: 'read'; surface: Texture; region: Rect }
  | { fn: 'write'; surface: Texture; at: { x: number; y: number } };

/** Records what the compositor asks of a runtime. */
class FakeBackend implements Backend<Texture> {
  projective = false;
  calls: Call[] = [];
  disposed = false;
  private ids = 0;
  private listeners = new Set<() => void>();

  createTexture(width: number, height: number, format: LayerFormat) {
    const texture = { id: ++this.ids, format };
    this.calls.push({ fn: 'createTexture', texture, width, height });
    return texture;
  }
  destroyTexture(texture: Texture) {
    this.calls.push({ fn: 'destroyTexture', texture });
  }
  clear(dst: Surface<Texture>, region: Rect) {
    this.calls.push({ fn: 'clear', dst: dst.texture, region });
  }
  composite(
    src: Surface<Texture>,
    dst: Surface<Texture>,
    op: string,
    srcToDst: Matrix,
    region: Rect,
    opacity: number,
  ) {
    this.calls.push({
      fn: 'composite',
      src: src.texture,
      dst: dst.texture,
      op,
      matrix: Array.from(srcToDst),
      region,
      opacity,
    });
  }
  erase(
    content: Surface<Texture>,
    contentToOut: Matrix,
    mask: Surface<Texture>,
    maskToOut: Matrix,
    out: Surface<Texture>,
    region: Rect,
  ) {
    this.calls.push({
      fn: 'erase',
      content: content.texture,
      contentToOut: Array.from(contentToOut),
      mask: mask.texture,
      maskToOut: Array.from(maskToOut),
      out: out.texture,
      region,
    });
  }
  async sample(
    queries: readonly {
      surface: Surface<Texture>;
      point: { x: number; y: number };
      radius: number;
    }[],
  ) {
    this.calls.push({
      fn: 'sample',
      queries: queries.map(({ surface, point, radius }) => ({
        surface: surface.texture,
        x: point.x,
        y: point.y,
        radius,
      })),
    });
    return queries.map((_, i) => (i + 1) / 10);
  }
  async isEmpty(surface: Surface<Texture>, region: Rect, threshold: number) {
    this.calls.push({
      fn: 'isEmpty',
      surface: surface.texture,
      region,
      threshold,
    });
    return false;
  }
  async read(surface: Surface<Texture>, region: Rect): Promise<Pixels> {
    this.calls.push({ fn: 'read', surface: surface.texture, region });
    const bytes = surface.format === 'rgba' ? 4 : 1;
    return {
      width: region.width,
      height: region.height,
      format: surface.format,
      data: new Uint8Array(region.width * region.height * bytes),
    };
  }
  write(
    surface: Surface<Texture>,
    _pixels: Pixels,
    at: { x: number; y: number },
  ) {
    this.calls.push({ fn: 'write', surface: surface.texture, at });
  }
  onLost(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  dispose() {
    this.disposed = true;
  }

  lose() {
    this.listeners.forEach((listener) => listener());
  }
  get listenerCount() {
    return this.listeners.size;
  }
  /** @returns the calls recorded since the last time, texture allocation aside */
  flush() {
    const calls = this.calls;
    this.calls = [];
    return calls;
  }
}

const identity = Array.from(IDENTITY);
const translate = (x: number, y: number) =>
  Array.from(resolveMatrix({ e: x, f: y }));
const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});
const FULL = rect(0, 0, 100, 80);

let backend: FakeBackend;
let compositor: Compositor<Texture>;

const layer = (format: LayerFormat = 'rgba', width = 100, height = 80) =>
  compositor.createLayer({ width, height, format });

beforeEach(() => {
  backend = new FakeBackend();
  compositor = createCompositor(backend);
});

describe('layers', () => {
  it('allocates and frees the texture of a layer it created', () => {
    const created = layer('alpha', 30, 20);
    expect(backend.flush()).toEqual([
      { fn: 'createTexture', texture: created.texture, width: 30, height: 20 },
    ]);
    expect(created).toMatchObject({ width: 30, height: 20, format: 'alpha' });
    expect(Array.from(created.transform)).toEqual(identity);

    created.dispose();
    created.dispose();
    expect(backend.flush()).toEqual([
      { fn: 'destroyTexture', texture: created.texture },
    ]);
  });

  it('does not free a wrapped texture', () => {
    const texture: Texture = { id: -1, format: 'rgba' };
    const wrapped = compositor.wrapLayer(texture, {
      width: 10,
      height: 10,
      format: 'rgba',
      transform: { e: 5 },
    });
    expect(wrapped.texture).toBe(texture);
    expect(wrapped.transform[12]).toBe(5);
    wrapped.dispose();
    compositor.dispose();
    expect(backend.flush()).toEqual([]);
  });

  it('copies the transform it is given', () => {
    const created = layer();
    const init = { a: 2, e: 3 };
    created.setTransform(init);
    init.a = 9;
    expect(Array.from(created.transform)).toEqual(
      Array.from(resolveMatrix({ a: 2, e: 3 })),
    );
  });

  it('rejects a size that is not whole pixels above 0', () => {
    expect(() => layer('rgba', 0, 10)).toThrow(RangeError);
    expect(() => layer('rgba', 10.5, 10)).toThrow(RangeError);
    expect(backend.flush()).toEqual([]);
  });

  it('rejects a layer of another compositor, a disposed layer and a foreign object', () => {
    const other = createCompositor(new FakeBackend());
    const foreign = other.createLayer({ width: 4, height: 4, format: 'rgba' });
    const out = layer();
    expect(() => compositor.clear(foreign)).toThrow(TypeError);
    expect(() =>
      compositor.clear({ ...out, texture: out.texture } as typeof out),
    ).toThrow(TypeError);
    out.dispose();
    expect(() => compositor.clear(out)).toThrow(/disposed/);
  });
});

describe('erase', () => {
  it('recomputes the entire output the first time, straight from a single mask', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    backend.flush();

    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(FULL);
    expect(backend.flush()).toEqual([
      {
        fn: 'erase',
        content: content.texture,
        contentToOut: identity,
        mask: mask.texture,
        maskToOut: identity,
        out: out.texture,
        region: FULL,
      },
    ]);
  });

  it('does nothing when nothing was damaged', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
    // a new array with the same masks is the same list
    expect(
      compositor.erase(content, [{ layer: mask, op: 'add', opacity: 1 }], out),
    ).toBeNull();
    expect(backend.flush()).toEqual([]);
  });

  it('recomputes only what was damaged, through the transforms', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    mask.setTransform({ e: 10, f: 20 });
    out.setTransform({ e: 4, f: 5 });
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    mask.invalidate(rect(1, 2, 3, 4));
    mask.invalidate(rect(6, 2, 2, 2));
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(7, 17, 7, 4),
    );
    const [call] = backend.flush();
    expect(call).toMatchObject({
      fn: 'erase',
      contentToOut: translate(-4, -5),
      maskToOut: translate(6, 15),
      region: rect(7, 17, 7, 4),
    });

    content.invalidate(rect(90.5, 70.5, 20, 20));
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(86, 65, 10, 10),
    );
    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
  });

  it('grows damage by the reach of resampling', () => {
    const content = layer();
    const mask = layer('alpha', 50, 40);
    const out = layer();
    // the mask has half the resolution of the output
    mask.setTransform({ a: 2, d: 2 });
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    mask.invalidate(rect(10, 10, 5, 5));
    // (9..16) × 2, then a pixel of the output on each side
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(17, 17, 16, 16),
    );
  });

  it('ignores damage outside of the output', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    mask.setTransform({ e: 500 });
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    mask.invalidate();
    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
    mask.invalidate(rect(-50, -50, 10, 10));
    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
    expect(backend.flush()).toEqual([]);
  });

  it.each([
    [
      'the transform of the content',
      (l: Layers) => l.content.setTransform({ e: 1 }),
    ],
    ['the transform of a mask', (l: Layers) => l.mask.setTransform({ a: 2 })],
    [
      'the transform of the output',
      (l: Layers) => l.out.setTransform({ f: 1 }),
    ],
    ['the output itself', (l: Layers) => l.out.invalidate(rect(0, 0, 1, 1))],
    [
      'the output being cleared',
      (l: Layers) => compositor.clear(l.out, rect(0, 0, 1, 1)),
    ],
    ['the runtime losing its resources', () => backend.lose()],
  ])('recomputes the entire output after a change of %s', (_, change) => {
    const layers = { content: layer(), mask: layer('alpha'), out: layer() };
    const { content, mask, out } = layers;
    compositor.erase(content, [{ layer: mask }], out);
    change(layers);
    backend.flush();

    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(FULL);
    expect(backend.flush()).toHaveLength(1);
    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
  });

  it('recomputes the entire output when the list of masks changes', () => {
    const content = layer();
    const other = layer();
    const mask = layer('alpha');
    const stroke = layer('alpha');
    const out = layer();
    const run = (...args: Parameters<typeof compositor.erase>) => {
      const region = compositor.erase(...args);
      backend.flush();
      return region;
    };
    run(content, [{ layer: mask }], out);

    expect(run(content, [{ layer: mask }, { layer: stroke }], out)).toEqual(
      FULL,
    );
    expect(run(content, [{ layer: mask }, { layer: stroke }], out)).toBeNull();
    expect(run(content, [{ layer: stroke }, { layer: mask }], out)).toEqual(
      FULL,
    );
    expect(
      run(content, [{ layer: stroke }, { layer: mask, op: 'subtract' }], out),
    ).toEqual(FULL);
    expect(
      run(
        content,
        [{ layer: stroke }, { layer: mask, op: 'subtract', opacity: 0.5 }],
        out,
      ),
    ).toEqual(FULL);
    expect(
      run(
        content,
        [{ layer: stroke }, { layer: mask, op: 'subtract', opacity: 0.5 }],
        out,
      ),
    ).toBeNull();
    expect(
      run(
        other,
        [{ layer: stroke }, { layer: mask, op: 'subtract', opacity: 0.5 }],
        out,
      ),
    ).toEqual(FULL);
  });

  it('folds several masks into one, in order', () => {
    const content = layer();
    const mask = layer('alpha');
    const stroke = layer('alpha');
    const out = layer();
    stroke.setTransform({ e: 3 });
    backend.flush();

    const masks = [
      { layer: mask },
      { layer: stroke, op: 'subtract', opacity: 0.25 },
    ] as const;
    compositor.erase(content, masks, out);
    const [create, ...calls] = backend.flush();
    expect(create).toMatchObject({
      fn: 'createTexture',
      width: 100,
      height: 80,
    });
    const scratch = (create as { texture: Texture }).texture;
    expect(scratch.format).toBe('alpha');
    expect(calls).toEqual([
      { fn: 'clear', dst: scratch, region: FULL },
      {
        fn: 'composite',
        src: mask.texture,
        dst: scratch,
        op: 'add',
        matrix: identity,
        region: FULL,
        opacity: 1,
      },
      {
        fn: 'composite',
        src: stroke.texture,
        dst: scratch,
        op: 'subtract',
        matrix: translate(3, 0),
        region: FULL,
        opacity: 0.25,
      },
      {
        fn: 'erase',
        content: content.texture,
        contentToOut: identity,
        mask: scratch,
        maskToOut: identity,
        out: out.texture,
        region: FULL,
      },
    ]);

    // the scratch is reused and only the damaged part of it is rebuilt
    stroke.invalidate(rect(10, 10, 4, 4));
    const region = rect(13, 10, 4, 4);
    expect(compositor.erase(content, masks, out)).toEqual(region);
    expect(
      backend
        .flush()
        .map((call) => [call.fn, (call as { region: Rect }).region]),
    ).toEqual([
      ['clear', region],
      ['composite', region],
      ['composite', region],
      ['erase', region],
    ]);
  });

  it('folds a single mask that is translucent or subtracts', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    backend.flush();
    compositor.erase(content, [{ layer: mask, opacity: 0.5 }], out);
    expect(backend.flush().map((call) => call.fn)).toEqual([
      'createTexture',
      'clear',
      'composite',
      'erase',
    ]);
    compositor.erase(content, [{ layer: mask, op: 'subtract' }], out);
    expect(backend.flush().map((call) => call.fn)).toEqual([
      'clear',
      'composite',
      'erase',
    ]);
  });

  it('clamps the opacity of a mask', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask, opacity: 7 }], out);
    expect(backend.flush().map((call) => call.fn)).toContain('erase');
    expect(compositor.erase(content, [{ layer: mask }], out)).toBeNull();
  });

  it('frees the scratch when it is no longer needed', () => {
    const content = layer();
    const mask = layer('alpha');
    const stroke = layer('alpha');
    const out = layer();
    backend.flush();
    compositor.erase(content, [{ layer: mask }, { layer: stroke }], out);
    const scratch = (backend.flush()[0] as { texture: Texture }).texture;

    compositor.erase(content, [{ layer: mask }], out);
    expect(backend.flush()).toEqual([
      { fn: 'destroyTexture', texture: scratch },
      expect.objectContaining({ fn: 'erase', mask: mask.texture }),
    ]);

    compositor.erase(content, [{ layer: mask }, { layer: stroke }], out);
    const again = (backend.flush()[0] as { texture: Texture }).texture;
    expect(again).not.toBe(scratch);
    out.dispose();
    expect(backend.flush()).toEqual([
      { fn: 'destroyTexture', texture: again },
      { fn: 'destroyTexture', texture: out.texture },
    ]);
  });

  it('copies the content when there is no mask', () => {
    const content = layer();
    const out = layer();
    content.setTransform({ e: 2 });
    backend.flush();
    expect(compositor.erase(content, [], out)).toEqual(FULL);
    expect(backend.flush()).toEqual([
      {
        fn: 'composite',
        src: content.texture,
        dst: out.texture,
        op: 'copy',
        matrix: translate(2, 0),
        region: FULL,
        opacity: 1,
      },
    ]);
  });

  it('damages its output for the next pass', () => {
    const content = layer();
    const mask = layer('alpha');
    const erased = layer();
    const final = layer();
    const run = () => {
      compositor.erase(content, [{ layer: mask }], erased);
      return compositor.erase(erased, [], final);
    };
    run();
    mask.invalidate(rect(5, 5, 2, 2));
    expect(run()).toEqual(rect(5, 5, 2, 2));
    expect(run()).toBeNull();
  });

  it('keeps damage correct when a pass has not run for many invalidations', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask }], out);
    for (let i = 0; i < 40; i++) {
      mask.invalidate(rect(i, i, 2, 2));
    }
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(0, 0, 41, 41),
    );
    mask.invalidate(rect(60, 60, 1, 1));
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(60, 60, 1, 1),
    );
  });

  it("can't read the layer it writes to", () => {
    const content = layer();
    const mask = layer('alpha');
    expect(() => compositor.erase(content, [{ layer: mask }], content)).toThrow(
      /writes to/,
    );
    expect(() =>
      compositor.erase(content, [{ layer: content }], mask),
    ).not.toThrow();
    expect(() => compositor.erase(content, [{ layer: mask }], mask)).toThrow(
      /writes to/,
    );
  });

  it('needs invertible transforms', () => {
    const content = layer();
    const out = layer();
    out.setTransform({ a: 0 });
    expect(() => compositor.erase(content, [], out)).toThrow(/invertible/);
  });

  it('refuses a projective matrix unless the backend can resample through it', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    mask.setTransform({ m14: 0.001 });
    backend.flush();
    expect(() => compositor.erase(content, [{ layer: mask }], out)).toThrow(
      /affine/,
    );
    expect(backend.flush()).toEqual([]);

    backend.projective = true;
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(FULL);
    // damage that can't be bounded falls back to the entire output
    mask.invalidate(rect(0, 0, 1, 1));
    mask.setTransform({ m14: -1 });
    compositor.erase(content, [{ layer: mask }], out);
    mask.invalidate(rect(50, 0, 10, 10));
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(FULL);
  });
});

interface Layers {
  content: ReturnType<typeof layer>;
  mask: ReturnType<typeof layer>;
  out: ReturnType<typeof layer>;
}

describe('stamp, clear and write', () => {
  it('stamps through both transforms and damages the destination', () => {
    const stroke = layer('alpha', 20, 20);
    const mask = layer('alpha');
    stroke.setTransform({ e: 30, f: 40 });
    mask.setTransform({ e: 10, f: 10 });
    backend.flush();

    expect(compositor.stamp(stroke, mask, 'add')).toEqual(rect(20, 30, 20, 20));
    expect(backend.flush()).toEqual([
      {
        fn: 'composite',
        src: stroke.texture,
        dst: mask.texture,
        op: 'add',
        matrix: translate(20, 30),
        region: rect(20, 30, 20, 20),
        opacity: 1,
      },
    ]);

    // not idempotent: it runs again as called
    expect(
      compositor.stamp(stroke, mask, 'subtract', rect(5, 5, 100, 2)),
    ).toEqual(rect(25, 35, 15, 2));
    expect(backend.flush()).toHaveLength(1);
  });

  it('returns null when nothing lands in the destination', () => {
    const stroke = layer('alpha', 20, 20);
    const mask = layer('alpha');
    stroke.setTransform({ e: 1000 });
    backend.flush();
    expect(compositor.stamp(stroke, mask, 'add')).toBeNull();
    stroke.setTransform({});
    expect(
      compositor.stamp(stroke, mask, 'add', rect(50, 50, 5, 5)),
    ).toBeNull();
    expect(backend.flush()).toEqual([]);
    expect(() => compositor.stamp(mask, mask, 'copy')).toThrow(/writes to/);
  });

  it('feeds the damage of a stamp to the passes that read the destination', () => {
    const content = layer();
    const stroke = layer('alpha', 20, 20);
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask }], out);
    stroke.setTransform({ e: 7, f: 9 });
    compositor.stamp(stroke, mask, 'add', rect(0, 0, 4, 4));
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(7, 9, 4, 4),
    );
  });

  it('clears a clipped rect and damages it', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    compositor.clear(mask, rect(90, 70, 50, 50));
    expect(backend.flush()).toEqual([
      { fn: 'clear', dst: mask.texture, region: rect(90, 70, 10, 10) },
    ]);
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(90, 70, 10, 10),
    );

    compositor.clear(mask, rect(200, 0, 5, 5));
    expect(backend.flush()).toHaveLength(1);
    compositor.clear(mask);
    expect(backend.flush()).toEqual([
      { fn: 'clear', dst: mask.texture, region: FULL },
    ]);
  });

  it('writes pixels and damages what they cover', () => {
    const content = layer();
    const mask = layer('alpha');
    const out = layer();
    compositor.erase(content, [{ layer: mask }], out);
    backend.flush();

    const pixels: Pixels = {
      width: 3,
      height: 2,
      format: 'alpha',
      data: new Uint8Array(6),
    };
    compositor.write(mask, pixels, { x: 98, y: 10 });
    expect(backend.flush()).toEqual([
      { fn: 'write', surface: mask.texture, at: { x: 98, y: 10 } },
    ]);
    expect(compositor.erase(content, [{ layer: mask }], out)).toEqual(
      rect(98, 10, 2, 2),
    );
    backend.flush();

    compositor.write(mask, pixels);
    expect(backend.flush()[0]).toEqual({
      fn: 'write',
      surface: mask.texture,
      at: { x: 0, y: 0 },
    });
    expect(() => compositor.write(content, pixels)).toThrow(TypeError);
    expect(() =>
      compositor.write(mask, { ...pixels, data: new Uint8Array(5) }),
    ).toThrow(RangeError);
  });
});

describe('apply', () => {
  const effect = (calls: unknown[], grow = 0): Effect<Texture> => ({
    mapDamage: grow
      ? ({ x, y, width, height }) =>
          rect(x - grow + 5, y - grow, width + 2 * grow, height + 2 * grow)
      : undefined,
    render(inputs, out, region) {
      calls.push({
        inputs: inputs.map(({ surface, toOut }) => [
          surface.texture,
          Array.from(toOut),
        ]),
        out: out.texture,
        region,
      });
    },
  });

  it('runs an effect on what was damaged, mapped by the effect', () => {
    const erased = layer();
    const out = layer();
    erased.setTransform({ e: 10 });
    const calls: unknown[] = [];
    const shadow = effect(calls, 3);

    expect(compositor.apply(shadow, [erased], out)).toEqual(FULL);
    expect(calls).toEqual([
      {
        inputs: [[erased.texture, translate(10, 0)]],
        out: out.texture,
        region: FULL,
      },
    ]);

    expect(compositor.apply(shadow, [erased], out)).toBeNull();
    erased.invalidate(rect(20, 20, 4, 4));
    expect(compositor.apply(shadow, [erased], out)).toEqual(
      rect(32, 17, 10, 10),
    );
    expect(calls).toHaveLength(2);
  });

  it('defaults to the same rect', () => {
    const erased = layer();
    const out = layer();
    const filter = effect([]);
    compositor.apply(filter, [erased], out);
    erased.invalidate(rect(20, 20, 4, 4));
    expect(compositor.apply(filter, [erased], out)).toEqual(rect(20, 20, 4, 4));
  });

  it('recomputes the entire output for another effect or other inputs', () => {
    const erased = layer();
    const other = layer();
    const out = layer();
    const calls: unknown[] = [];
    const first = effect(calls);
    compositor.apply(first, [erased], out);
    expect(compositor.apply(effect(calls), [erased], out)).toEqual(FULL);
    compositor.apply(first, [erased], out);
    expect(compositor.apply(first, [erased, other], out)).toEqual(FULL);
    expect(compositor.apply(first, [erased, other], out)).toBeNull();
    backend.lose();
    expect(compositor.apply(first, [erased, other], out)).toEqual(FULL);
    expect(() => compositor.apply(first, [out], out)).toThrow(/writes to/);
  });

  it('chains after erase', () => {
    const content = layer();
    const mask = layer('alpha');
    const erased = layer();
    const out = layer();
    const shadow = effect([], 2);
    const run = () => {
      compositor.erase(content, [{ layer: mask }], erased);
      return compositor.apply(shadow, [erased], out);
    };
    run();
    mask.invalidate(rect(40, 40, 1, 1));
    expect(run()).toEqual(rect(43, 38, 5, 5));
    expect(run()).toBeNull();
  });
});

describe('queries', () => {
  it('maps hit test queries to pixels and reads them back at once', async () => {
    const mask = layer('alpha');
    const erased = layer();
    mask.setTransform({ a: 2, d: 4, e: 10, f: 20 });
    backend.flush();

    const result = await compositor.hitTest([
      { layer: mask, point: { x: 30, y: 60 }, radius: 8 },
      // outside
      { layer: mask, point: { x: 0, y: 0 } },
      { layer: erased, point: { x: 5, y: 6 } },
      // outside, within reach of the radius
      { layer: erased, point: { x: -2, y: 6 }, radius: 3 },
      { layer: erased, point: { x: 100, y: 6 } },
    ]);
    expect(result).toEqual([0.1, 0, 0.2, 0.3, 0]);
    expect(backend.flush()).toEqual([
      {
        fn: 'sample',
        queries: [
          { surface: mask.texture, x: 10, y: 10, radius: 4 },
          { surface: erased.texture, x: 5, y: 6, radius: 0 },
          { surface: erased.texture, x: -2, y: 6, radius: 3 },
        ],
      },
    ]);
  });

  it('does not reach the runtime when every query misses', async () => {
    const mask = layer('alpha');
    backend.flush();
    expect(
      await compositor.hitTest([{ layer: mask, point: { x: -1, y: -1 } }]),
    ).toEqual([0]);
    expect(await compositor.hitTest([])).toEqual([]);
    expect(backend.flush()).toEqual([]);
  });

  it('isEmpty', async () => {
    const erased = layer();
    backend.flush();
    expect(await compositor.isEmpty(erased)).toBe(false);
    expect(
      await compositor.isEmpty(erased, {
        threshold: 0.1,
        rect: rect(-5, -5, 10, 10),
      }),
    ).toBe(false);
    expect(
      await compositor.isEmpty(erased, { rect: rect(500, 0, 10, 10) }),
    ).toBe(true);
    expect(backend.flush()).toEqual([
      { fn: 'isEmpty', surface: erased.texture, region: FULL, threshold: 0 },
      {
        fn: 'isEmpty',
        surface: erased.texture,
        region: rect(0, 0, 5, 5),
        threshold: 0.1,
      },
    ]);
  });

  it('read', async () => {
    const mask = layer('alpha');
    backend.flush();
    expect(await compositor.read(mask, rect(95, 0, 10, 2))).toMatchObject({
      width: 5,
      height: 2,
      format: 'alpha',
    });
    expect(await compositor.read(mask, rect(500, 0, 10, 2))).toEqual({
      width: 0,
      height: 0,
      format: 'alpha',
      data: new Uint8Array(0),
    });
    expect((await compositor.read(mask)).data).toHaveLength(8000);
    expect(backend.flush()).toEqual([
      { fn: 'read', surface: mask.texture, region: rect(95, 0, 5, 2) },
      { fn: 'read', surface: mask.texture, region: FULL },
    ]);
  });

  it('rejects instead of throwing', async () => {
    const mask = layer('alpha');
    mask.dispose();
    await expect(compositor.isEmpty(mask)).rejects.toThrow(/disposed/);
    await expect(compositor.read(mask)).rejects.toThrow(/disposed/);
    await expect(
      compositor.hitTest([{ layer: mask, point: { x: 0, y: 0 } }]),
    ).rejects.toThrow(/disposed/);
  });
});

describe('lifecycle', () => {
  it('forwards the loss of the runtime', () => {
    let lost = 0;
    const off = compositor.onLost(() => lost++);
    backend.lose();
    off();
    backend.lose();
    expect(lost).toBe(1);
  });

  it('frees what it allocated and leaves the backend to its owner', () => {
    const content = layer();
    const mask = layer('alpha');
    const stroke = layer('alpha');
    const out = compositor.wrapLayer(
      { id: -1, format: 'rgba' },
      { width: 100, height: 80, format: 'rgba' },
    );
    backend.flush();
    compositor.erase(content, [{ layer: mask }, { layer: stroke }], out);
    const scratch = (backend.flush()[0] as { texture: Texture }).texture;

    compositor.dispose();
    compositor.dispose();
    const destroyed = backend
      .flush()
      .map((call) => call.fn === 'destroyTexture' && call.texture);
    expect(destroyed).toHaveLength(4);
    expect(destroyed).toEqual(
      expect.arrayContaining([
        content.texture,
        mask.texture,
        stroke.texture,
        scratch,
      ]),
    );
    expect(backend.disposed).toBe(false);
    expect(backend.listenerCount).toBe(0);
    expect(() => layer()).toThrow(/disposed/);
    expect(() => compositor.clear(out)).toThrow(/disposed/);
  });
});
