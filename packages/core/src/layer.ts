import { resolveMatrix } from './matrix.js';
import { clipToSize, containsRect, union } from './rect.js';
import type {
  Layer,
  LayerFormat,
  LayerOptions,
  Matrix,
  MatrixInit,
  Rect,
} from './types.js';

/**
 * How many entries of damage a layer keeps apart.
 * Past that the oldest are merged, which is correct but coarser for a pass that has not run in a while.
 */
const MAX_DAMAGE_ENTRIES = 16;

interface DamageEntry {
  /** the value of {@link LayerImpl.seq} once this damage was reported */
  seq: number;
  rect: Rect;
}

/**
 * The layer handed out by a compositor.
 *
 * It keeps a log of what was invalidated and when, so that each pass that reads the layer
 * can ask for what changed since it last ran, without the layer knowing its readers.
 */
export class LayerImpl<T> implements Layer<T> {
  readonly texture: T;
  readonly width: number;
  readonly height: number;
  readonly format: LayerFormat;

  /**
   * Counts invalidations. A pass stores it after running and compares it the next time.
   */
  seq = 0;
  disposed = false;

  private matrix: Matrix;
  private log: DamageEntry[] = [];

  constructor(
    texture: T,
    { width, height, format, transform }: LayerOptions,
    /** the compositor that created the layer */
    readonly owner: object,
    /** frees what the compositor holds for the layer, the texture included if it owns it */
    private readonly release: (layer: LayerImpl<T>) => void,
  ) {
    assertSize(width, height);
    this.texture = texture;
    this.width = width;
    this.height = height;
    this.format = format;
    this.matrix = resolveMatrix(transform);
  }

  get transform(): Matrix {
    return this.matrix;
  }

  get bounds(): Rect {
    return { x: 0, y: 0, width: this.width, height: this.height };
  }

  setTransform(transform: MatrixInit): void {
    // Passes compare the matrix they last ran with to the current one,
    // so there is nothing to log.
    this.matrix = resolveMatrix(transform);
  }

  invalidate(rect?: Rect): void {
    const bounds = this.bounds;
    const clipped = rect ? clipToSize(rect, this.width, this.height) : bounds;
    if (!clipped) {
      return;
    }
    this.seq++;
    if (containsRect(clipped, bounds)) {
      // supersedes everything before it
      this.log = [{ seq: this.seq, rect: bounds }];
      return;
    }
    this.log.push({ seq: this.seq, rect: clipped });
    if (this.log.length > MAX_DAMAGE_ENTRIES) {
      const [first, second] = this.log;
      this.log.splice(0, 2, {
        seq: second.seq,
        rect: union(first.rect, second.rect)!,
      });
    }
  }

  /**
   * @param seq the value of {@link LayerImpl.seq} when the caller last looked
   * @returns what was invalidated since, in layer pixels, `null` if nothing was
   */
  damageSince(seq: number): Rect | null {
    let damage: Rect | null = null;
    for (let i = this.log.length - 1; i >= 0 && this.log[i].seq > seq; i--) {
      damage = union(damage, this.log[i].rect);
    }
    return damage;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.log = [];
    this.release(this);
  }
}

export function assertSize(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RangeError(
      `erase2d: a layer needs a size in whole pixels above 0, got ${width} × ${height}`,
    );
  }
}
