import { assertSize, LayerImpl } from './layer.js';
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
} from './matrix.js';
import { clipToSize, inflate, intersect, roundOut, union } from './rect.js';
import type {
  Backend,
  Compositor,
  Effect,
  HitTestQuery,
  IsEmptyOptions,
  Layer,
  LayerOptions,
  Mask,
  MaskOp,
  Matrix,
  Pixels,
  Point,
  Rect,
  StampOp,
  Surface,
} from './types.js';

/** An input of a derived pass, as it was when the pass last ran. */
interface InputState<T> {
  layer: LayerImpl<T>;
  /** maps pixels of the input to pixels of the output */
  toOut: Matrix;
  /** {@link LayerImpl.seq} of the input */
  seq: number;
}

interface MaskState<T> extends InputState<T> {
  op: MaskOp;
  opacity: number;
}

interface PassState {
  /** @see CompositorImpl.epoch */
  epoch: number;
  /** {@link LayerImpl.seq} of the output once the pass wrote to it: anything else writing to it voids the state */
  outSeq: number;
}

interface EraseState<T> extends PassState {
  content: InputState<T>;
  masks: MaskState<T>[];
  /** where several masks are folded into one, on the pixel grid of the output */
  scratch: Surface<T> | null;
}

interface ApplyState<T> extends PassState {
  effect: Effect<T>;
  inputs: InputState<T>[];
}

/**
 * @param backend the runtime to composite with.
 * It stays owned by the caller: disposing the compositor does not dispose it,
 * so that several compositors can share one.
 */
export function createCompositor<T>(backend: Backend<T>): Compositor<T> {
  return new CompositorImpl(backend);
}

class CompositorImpl<T> implements Compositor<T> {
  /** layers whose texture this compositor allocated */
  private readonly owned = new Set<LayerImpl<T>>();
  private readonly scratches = new Set<Surface<T>>();
  private readonly erased = new WeakMap<LayerImpl<T>, EraseState<T>>();
  private readonly applied = new WeakMap<LayerImpl<T>, ApplyState<T>>();
  /** Counts losses of the runtime: what a pass knew before one is void. */
  private epoch = 0;
  private disposed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly backend: Backend<T>) {
    this.unsubscribe = backend.onLost(() => {
      this.epoch++;
    });
  }

  // -------------------------------------------------------------------------
  // Layers
  // -------------------------------------------------------------------------

  createLayer(options: LayerOptions): Layer<T> {
    this.assertAlive();
    assertSize(options.width, options.height);
    const layer = new LayerImpl(
      this.backend.createTexture(options.width, options.height, options.format),
      options,
      this,
      this.release,
    );
    this.owned.add(layer);
    return layer;
  }

  wrapLayer(texture: T, options: LayerOptions): Layer<T> {
    this.assertAlive();
    return new LayerImpl(texture, options, this, this.release);
  }

  private release = (layer: LayerImpl<T>) => {
    const scratch = this.erased.get(layer)?.scratch;
    if (scratch) {
      this.destroyScratch(scratch);
    }
    this.erased.delete(layer);
    this.applied.delete(layer);
    if (this.owned.delete(layer)) {
      this.backend.destroyTexture(layer.texture);
    }
  };

  private own(layer: Layer<T>): LayerImpl<T> {
    this.assertAlive();
    if (!(layer instanceof LayerImpl) || layer.owner !== this) {
      throw new TypeError(
        'erase2d: the layer was not created by this compositor',
      );
    }
    if (layer.disposed) {
      throw new Error('erase2d: the layer was disposed');
    }
    return layer;
  }

  private assertAlive() {
    if (this.disposed) {
      throw new Error('erase2d: the compositor was disposed');
    }
  }

  // -------------------------------------------------------------------------
  // Geometry
  // -------------------------------------------------------------------------

  private inverseOf(layer: LayerImpl<T>): Matrix {
    const inverse = invert(layer.transform);
    if (!inverse) {
      throw new Error('erase2d: the transform of a layer has to be invertible');
    }
    return inverse;
  }

  /**
   * @param outInverse the inverse of the transform of the output
   */
  private input(layer: LayerImpl<T>, outInverse: Matrix): InputState<T> {
    const toOut = multiply(outInverse, layer.transform);
    if (!this.backend.projective && !isAffine2D(toOut)) {
      throw new Error(
        'erase2d: the backend can only resample through a matrix that is affine in 2D',
      );
    }
    return { layer, toOut, seq: layer.seq };
  }

  // -------------------------------------------------------------------------
  // Imperative operations
  // -------------------------------------------------------------------------

  clear(layer: Layer<T>, rect?: Rect): void {
    const target = this.own(layer);
    const region = clipToSize(
      rect ?? target.bounds,
      target.width,
      target.height,
    );
    if (!region) {
      return;
    }
    this.backend.clear(target, region);
    target.invalidate(region);
  }

  stamp(src: Layer<T>, dst: Layer<T>, op: StampOp, rect?: Rect): Rect | null {
    const source = this.own(src);
    const target = this.own(dst);
    assertDistinct(source, target);
    const { toOut } = this.input(source, this.inverseOf(target));
    const part = rect ? intersect(rect, source.bounds) : source.bounds;
    const region =
      part && clipToSize(mapRect(toOut, part), target.width, target.height);
    if (!region) {
      return null;
    }
    this.backend.composite(source, target, op, toOut, region, 1);
    target.invalidate(region);
    return region;
  }

  write(layer: Layer<T>, pixels: Pixels, at: Point = { x: 0, y: 0 }): void {
    const target = this.own(layer);
    if (pixels.format !== target.format) {
      throw new TypeError(
        `erase2d: can't write "${pixels.format}" pixels to a "${target.format}" layer`,
      );
    }
    const bytes =
      pixels.width * pixels.height * (pixels.format === 'rgba' ? 4 : 1);
    if (pixels.data.length !== bytes) {
      throw new RangeError(
        `erase2d: expected ${bytes} bytes of pixels, got ${pixels.data.length}`,
      );
    }
    const origin = { x: Math.round(at.x), y: Math.round(at.y) };
    const region = clipToSize(
      { ...origin, width: pixels.width, height: pixels.height },
      target.width,
      target.height,
    );
    if (!region) {
      return;
    }
    this.backend.write(target, pixels, origin);
    target.invalidate(region);
  }

  // -------------------------------------------------------------------------
  // Derived passes
  // -------------------------------------------------------------------------

  erase(
    content: Layer<T>,
    masks: readonly Mask<T>[],
    out: Layer<T>,
  ): Rect | null {
    const target = this.own(out);
    const outInverse = this.inverseOf(target);
    const next: EraseState<T> = {
      epoch: this.epoch,
      outSeq: 0,
      content: this.input(
        assertDistinct(this.own(content), target),
        outInverse,
      ),
      masks: masks.map(({ layer, op = 'add', opacity = 1 }) => ({
        ...this.input(assertDistinct(this.own(layer), target), outInverse),
        op,
        opacity: Math.min(Math.max(opacity, 0), 1),
      })),
      scratch: null,
    };
    const prev = this.erased.get(target);
    const incremental =
      !!prev &&
      this.isCurrent(prev, target) &&
      sameInput(prev.content, next.content) &&
      prev.masks.length === next.masks.length &&
      prev.masks.every((mask, i) => {
        const other = next.masks[i];
        return (
          sameInput(mask, other) &&
          mask.op === other.op &&
          mask.opacity === other.opacity
        );
      });
    const region = incremental
      ? damageOf([prev.content, ...prev.masks], target)
      : target.bounds;
    if (!region) {
      return null;
    }

    const { backend } = this;
    const [mask] = next.masks;
    // A single mask that accumulates at full strength is the coverage as is.
    const direct =
      next.masks.length === 1 && mask.op === 'add' && mask.opacity === 1;
    const folds = next.masks.length > 0 && !direct;
    if (folds) {
      next.scratch = prev?.scratch ?? this.createScratch(target);
    } else if (prev?.scratch) {
      this.destroyScratch(prev.scratch);
    }

    const { layer, toOut } = next.content;
    if (!mask) {
      // nothing is erased
      backend.composite(layer, target, 'copy', toOut, region, 1);
    } else if (direct) {
      backend.erase(layer, toOut, mask.layer, mask.toOut, target, region);
    } else {
      const scratch = next.scratch!;
      backend.clear(scratch, region);
      for (const each of next.masks) {
        backend.composite(
          each.layer,
          scratch,
          each.op,
          each.toOut,
          region,
          each.opacity,
        );
      }
      backend.erase(layer, toOut, scratch, IDENTITY, target, region);
    }

    target.invalidate(region);
    next.outSeq = target.seq;
    this.erased.set(target, next);
    return region;
  }

  apply(
    effect: Effect<T>,
    inputs: readonly Layer<T>[],
    out: Layer<T>,
  ): Rect | null {
    const target = this.own(out);
    const outInverse = this.inverseOf(target);
    const next: ApplyState<T> = {
      epoch: this.epoch,
      outSeq: 0,
      effect,
      inputs: inputs.map((layer) =>
        this.input(assertDistinct(this.own(layer), target), outInverse),
      ),
    };
    const prev = this.applied.get(target);
    const incremental =
      !!prev &&
      this.isCurrent(prev, target) &&
      prev.effect === effect &&
      prev.inputs.length === next.inputs.length &&
      prev.inputs.every((input, i) => sameInput(input, next.inputs[i]));
    const region = incremental
      ? damageOf(prev.inputs, target, effect)
      : target.bounds;
    if (!region) {
      return null;
    }
    effect.render(
      next.inputs.map(({ layer, toOut }) => ({ surface: layer, toOut })),
      target,
      region,
    );
    target.invalidate(region);
    next.outSeq = target.seq;
    this.applied.set(target, next);
    return region;
  }

  /** Whether what a pass knew about its output still holds. */
  private isCurrent(state: PassState, out: LayerImpl<T>) {
    return state.epoch === this.epoch && state.outSeq === out.seq;
  }

  private createScratch(out: LayerImpl<T>): Surface<T> {
    const scratch: Surface<T> = {
      texture: this.backend.createTexture(out.width, out.height, 'alpha'),
      width: out.width,
      height: out.height,
      format: 'alpha',
    };
    this.scratches.add(scratch);
    return scratch;
  }

  private destroyScratch(scratch: Surface<T>) {
    if (this.scratches.delete(scratch)) {
      this.backend.destroyTexture(scratch.texture);
    }
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  async hitTest(queries: readonly HitTestQuery<T>[]): Promise<number[]> {
    const result = new Array<number>(queries.length).fill(0);
    const samples: { surface: Surface<T>; point: Point; radius: number }[] = [];
    const indices: number[] = [];
    queries.forEach((query, index) => {
      const layer = this.own(query.layer);
      const toPixels = this.inverseOf(layer);
      const point = mapPoint(toPixels, query.point);
      if (!point) {
        return;
      }
      const radius = Math.max(query.radius ?? 0, 0) * maxScale(toPixels);
      if (
        point.x + radius < 0 ||
        point.y + radius < 0 ||
        point.x - radius >= layer.width ||
        point.y - radius >= layer.height
      ) {
        // outside of the layer
        return;
      }
      samples.push({ surface: layer, point, radius });
      indices.push(index);
    });
    if (samples.length > 0) {
      const alphas = await this.backend.sample(samples);
      alphas.forEach((alpha, i) => {
        result[indices[i]] = alpha;
      });
    }
    return result;
  }

  async isEmpty(
    layer: Layer<T>,
    { threshold = 0, rect }: IsEmptyOptions = {},
  ): Promise<boolean> {
    const target = this.own(layer);
    const region = clipToSize(
      rect ?? target.bounds,
      target.width,
      target.height,
    );
    return !region || this.backend.isEmpty(target, region, threshold);
  }

  async read(layer: Layer<T>, rect?: Rect): Promise<Pixels> {
    const target = this.own(layer);
    const region = clipToSize(
      rect ?? target.bounds,
      target.width,
      target.height,
    );
    if (!region) {
      return {
        width: 0,
        height: 0,
        format: target.format,
        data: new Uint8Array(0),
      };
    }
    return this.backend.read(target, region);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  onLost(listener: () => void): () => void {
    this.assertAlive();
    return this.backend.onLost(listener);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    for (const layer of [...this.owned]) {
      layer.dispose();
    }
    for (const scratch of [...this.scratches]) {
      this.destroyScratch(scratch);
    }
    this.unsubscribe();
    this.disposed = true;
  }
}

/** A pass can't read the layer it writes to. */
function assertDistinct<T>(
  input: LayerImpl<T>,
  out: LayerImpl<T>,
): LayerImpl<T> {
  if (input === out) {
    throw new Error("erase2d: a pass can't read the layer it writes to");
  }
  return input;
}

function sameInput<T>(a: InputState<T>, b: InputState<T>) {
  return a.layer === b.layer && matrixEquals(a.toOut, b.toOut);
}

/**
 * @param inputs as they were when the pass last ran
 * @returns what a pass has to recompute, in pixels of {@link out}, `null` if nothing
 */
function damageOf<T>(
  inputs: readonly InputState<T>[],
  out: LayerImpl<T>,
  effect?: Effect<T>,
): Rect | null {
  let damage: Rect | null = null;
  for (const { layer, toOut, seq } of inputs) {
    const rect = layer.damageSince(seq);
    if (!rect) {
      continue;
    }
    let mapped: Rect;
    if (isIntegerTranslation(toOut)) {
      mapped = mapRect(toOut, rect);
    } else {
      // Resampling spreads a pixel onto its neighbours: one pixel of the input when it is magnified,
      // one pixel of the output when it is minified.
      mapped = inflate(roundOut(mapRect(toOut, inflate(rect, 1))), 1);
    }
    damage = union(damage, effect?.mapDamage?.(mapped) ?? mapped);
  }
  return damage && clipToSize(damage, out.width, out.height);
}
