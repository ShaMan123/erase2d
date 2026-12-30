/**
 * Core interfaces of the erasing pipeline.
 *
 * The core knows nothing about brushes, frameworks or rendering APIs.
 * It composites layers: `out = content × (1 − coverage of masks)`.
 *
 * - {@link Compositor} is what a host (fabric, konva, pixi, an html-in-canvas app...) calls.
 *   It is implemented once by the core and owns all geometry: transforms and damage.
 * - {@link Backend} is what a runtime (Canvas 2D, WebGL2, WebGPU, Skia...) implements.
 *   It receives resolved matrices and pixel regions and has no geometry logic of its own.
 *
 * `T` is the native handle of the runtime:
 * a canvas or `ImageBitmap`, a `WebGLTexture`, a `GPUTexture`, an `SkImage`...
 *
 * Not core concerns:
 * - Brushes: whatever draws into a mask is the brush.
 * - Vector export of erased content (SVG, PDF): masks are raster, mitigating that is the responsibility of the backend.
 */

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/**
 * Geometry inputs are structurally the DOM dictionaries (`DOMMatrixInit`, `DOMPointInit`, `DOMRectInit`):
 * a `DOMMatrix`, a `DOMPoint` or a `DOMRect` can be passed as is, and so can a plain object.
 * The DOM classes themselves are not used: they don't exist in every runtime (Node, native) and they are mutable.
 */

/**
 * A transform to set, structurally a `DOMMatrixInit`.
 * Either the 2D members `a..f` or the 4x4 members `m11..m44`, missing members default to identity.
 *
 * A 4x4 matrix that is not affine in 2D (perspective, a plane tilted in 3D)
 * is accepted only by a backend that is {@link Backend.projective}.
 */
export interface MatrixInit {
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  f?: number;
  m11?: number;
  m12?: number;
  m13?: number;
  m14?: number;
  m21?: number;
  m22?: number;
  m23?: number;
  m24?: number;
  m31?: number;
  m32?: number;
  m33?: number;
  m34?: number;
  m41?: number;
  m42?: number;
  m43?: number;
  m44?: number;
  is2D?: boolean;
}

/**
 * A resolved transform: 16 numbers, column major, the layout of `DOMMatrix.toFloat64Array()`.
 * Turn it into a DOM object with `DOMMatrix.fromFloat64Array(matrix)`.
 */
export type Matrix = Readonly<Float64Array>;

/** Structurally a `DOMPointInit`. */
export interface Point {
  x: number;
  y: number;
}

/**
 * Structurally a `DOMRectInit`.
 * Returned rects are plain objects, turn one into a DOM object with `DOMRect.fromRect(rect)`.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Straight (non premultiplied) color, each channel in `0..1`. */
export type Color = readonly [r: number, g: number, b: number, a: number];

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/**
 * - `rgba`: content and results
 * - `alpha`: masks, coverage only. A runtime without single channel targets (Canvas 2D) may back it with rgba.
 */
export type LayerFormat = 'rgba' | 'alpha';

export interface LayerOptions {
  /** in pixels */
  width: number;
  /** in pixels */
  height: number;
  format: LayerFormat;
  /** @see Layer.transform, defaults to identity */
  transform?: MatrixInit;
}

/**
 * A 2D buffer and where it sits in object space.
 *
 * Contract:
 * - Color is premultiplied by alpha.
 * - Sampling outside the bounds of a layer yields transparent:
 *   content that is not there, a mask that erases nothing.
 * - Only alpha is read from a mask: `0` keeps, `1` erases.
 */
export interface Layer<T> {
  /**
   * The native handle. The host draws into it with the runtime's own API
   * and calls {@link invalidate} afterwards.
   */
  readonly texture: T;
  readonly width: number;
  readonly height: number;
  readonly format: LayerFormat;

  /**
   * Maps layer pixels to object space.
   * Lets a layer have a resolution and an origin of its own
   * and keeps a mask attached to its object when the object moves, scales or is zoomed.
   */
  readonly transform: Matrix;

  /**
   * Copies {@link transform}: mutating the object afterwards has no effect.
   * Invalidates the passes that read this layer.
   */
  setTransform(transform: MatrixInit): void;

  /**
   * Reports that pixels changed. This is the only source of damage:
   * every pass derives the region it has to update from it.
   *
   * @param rect in layer pixels, omit to invalidate the entire layer.
   * A rect that is too large is correct but slower, a rect that is too small leaves stale pixels.
   */
  invalidate(rect?: Rect): void;

  /** Frees the texture unless the layer was created by {@link Compositor.wrapLayer}. */
  dispose(): void;
}

/**
 * - `add`: accumulates coverage, `dst = dst + src × (1 − dst)`
 * - `subtract`: removes coverage, `dst = dst × (1 − src)`. This is how erasing is undone ("inverted" erasing).
 */
export type MaskOp = 'add' | 'subtract';

/**
 * - `copy`: replaces the destination, `dst = src`. Used to snapshot, restore, clone and resize layers.
 */
export type StampOp = MaskOp | 'copy';

export interface Mask<T> {
  layer: Layer<T>;
  /** defaults to `add` */
  op?: MaskOp;
  /**
   * Scales the alpha of {@link layer}, in `0..1`. Defaults to `1`.
   * Lets a translucent stroke be drawn opaque, segment by segment, without its overlaps adding up.
   */
  opacity?: number;
}

// ---------------------------------------------------------------------------
// Passes
// ---------------------------------------------------------------------------

/** An input of an {@link Effect}, resolved by the compositor. */
export interface EffectInput<T> {
  surface: Surface<T>;
  /** maps pixels of the input to pixels of the output */
  toOut: Matrix;
}

/**
 * A post production pass: anything computed from what is left of an object after erasing.
 * Shadow, glow, outline, blur, color filters...
 *
 * An effect is written for a runtime, it draws with the native handles.
 * It is an immutable value: to change its parameters pass a new effect,
 * which recomputes the entire output.
 */
export interface Effect<T> {
  /**
   * How damage travels through the effect:
   * the rect of the output that depends on {@link rect} of an input, both in pixels of the output.
   * A blur grows it by its radius, a shadow also shifts it by its offset.
   * Defaults to the same rect, which fits an effect that maps each pixel to itself (a color filter).
   */
  mapDamage?(rect: Rect): Rect;

  /**
   * Recomputes {@link region} of {@link out} from {@link inputs}.
   * Nothing outside of {@link region} may change.
   * @param region in pixels of {@link out}, already clipped to it and rounded outward
   */
  render(
    inputs: readonly EffectInput<T>[],
    out: Surface<T>,
    region: Rect,
  ): void;
}

/**
 * Options of the shadow {@link Effect} that every backend ships, so that they share a signature:
 * `shadow(options: ShadowOptions): Effect<T>`. It writes the shadow only.
 */
export interface ShadowOptions {
  /** in pixels of the output layer */
  offset: Point;
  /**
   * Standard deviation of the gaussian, in pixels of the output layer.
   * Canvas 2D `shadowBlur` equals `2 × sigma`.
   */
  sigma: number;
  color: Color;
}

export interface HitTestQuery<T> {
  /**
   * The layer to sample:
   * - the output of {@link Compositor.erase} to find what is visible, shadow excluded
   * - a mask to find what is erased
   */
  layer: Layer<T>;
  /** in object space */
  point: Point;
  /**
   * In object space, for touch and coarse pointers.
   * The result is the highest alpha found within the radius. Defaults to `0`, a single sample.
   */
  radius?: number;
}

export interface IsEmptyOptions {
  /**
   * Alpha in `0..1` at or below which a pixel counts as empty. Defaults to `0`.
   * A soft brush leaves faint residue so a host will usually want a value above `0`.
   */
  threshold?: number;
  /** in layer pixels, defaults to the entire layer */
  rect?: Rect;
}

/**
 * Pixels on the CPU, for persistence, undo and context loss recovery.
 * Straight (non premultiplied) alpha, rows top to bottom.
 */
export interface Pixels {
  width: number;
  height: number;
  format: LayerFormat;
  /** 4 bytes per pixel for `rgba`, 1 byte per pixel for `alpha` */
  data: Uint8Array | Uint8ClampedArray;
}

// ---------------------------------------------------------------------------
// Host facing API
// ---------------------------------------------------------------------------

/**
 * Passes come in two kinds:
 * - **Derived** passes ({@link erase}, {@link apply}) are idempotent.
 *   They recompute their output from their inputs and only where the inputs were damaged since the pass last ran for that output.
 *   Changing an input's transform, the list of masks or the effect recomputes the entire output.
 * - **Imperative** operations ({@link stamp}, {@link clear}, {@link write}) run once, as called, and damage their destination.
 *
 * Passes are synchronous: they are queued to the runtime in call order.
 * Only queries that read back from the runtime are asynchronous.
 *
 * ## Live preview
 *
 * Erasing changes the layer of an object, not the finished picture.
 * The picture is a stack, bottom to top:
 * what is below the object, its effects (a shadow lands under it), the object, what is above it.
 * It can't be patched in place: on every pointer move
 * the damaged part of the picture has to be rebuilt from the stack, in order.
 * {@link erase} and {@link apply} return the rect that changed for that purpose.
 *
 * - A host that can redraw a part of its scene clips to that rect and redraws the objects that intersect it.
 * - A host that can only redraw all of it pays for the entire scene on every move.
 *   It should cache what is not being erased for the duration of a stroke, see {@link Presenter}.
 */
export interface Compositor<T> {
  /** Allocates a transparent layer. */
  createLayer(options: LayerOptions): Layer<T>;

  /**
   * Wraps a texture the host owns, without copying it.
   * The host keeps ownership: {@link Layer.dispose} does not free it.
   */
  wrapLayer(texture: T, options: LayerOptions): Layer<T>;

  /**
   * Clears to transparent.
   * @param rect in layer pixels, defaults to the entire layer
   */
  clear(layer: Layer<T>, rect?: Rect): void;

  /**
   * Composites {@link src} into {@link dst}, resampling through both transforms.
   *
   * Not idempotent: stamping the same pixels twice with `add` accumulates twice.
   * Use it to commit, not to preview: pass a stroke in progress to {@link erase} as a mask of its own
   * and stamp it into the object's mask once, when the stroke ends.
   *
   * @param rect the part of {@link src} to composite, in pixels of {@link src}. Defaults to all of it.
   * @returns the damaged rect in pixels of {@link dst}, `null` if nothing was drawn
   */
  stamp(src: Layer<T>, dst: Layer<T>, op: StampOp, rect?: Rect): Rect | null;

  /**
   * `out = content × (1 − coverage)`
   *
   * {@link content} has to be rendered bare: no shadow, no filter, opacity 1, blend mode normal.
   * Whatever is computed from an object's pixels has to be computed from what is left of them,
   * so it runs on the output, by {@link apply} or by the host.
   *
   * Coverage is folded over {@link masks} in order, each through its own transform.
   * Several masks cover what a single one can't without copies:
   * - the object's committed mask and the stroke in progress
   * - the object's own mask and the masks of its ancestors, so that a group can be erased
   *   while each leaf still casts a shadow of what is left of it
   *
   * @returns the rect of {@link out} that changed, in its pixels, `null` if nothing did.
   * A host limits its own redraw to it, see the live preview section of {@link Compositor}.
   */
  erase(
    content: Layer<T>,
    masks: readonly Mask<T>[],
    out: Layer<T>,
  ): Rect | null;

  /**
   * Runs a post production pass: {@link out} is computed from {@link inputs} by {@link effect}.
   *
   * Passes chain: the output of {@link erase} is the input of the first effect,
   * the output of an effect is the input of the next.
   * An effect that grows its input (blur, shadow) needs an output layer that is large enough for it.
   *
   * Optional for a host that has effects of its own:
   * a Canvas 2D host can draw the output of {@link erase} with its own shadow and filter settings.
   *
   * @returns the rect of {@link out} that changed, in its pixels, `null` if nothing did
   */
  apply(
    effect: Effect<T>,
    inputs: readonly Layer<T>[],
    out: Layer<T>,
  ): Rect | null;

  /**
   * Samples alpha on the runtime, all queries in a single read back.
   * @returns alpha in `0..1` for each query, in order. `0` outside of the layer.
   */
  hitTest(queries: readonly HitTestQuery<T>[]): Promise<number[]>;

  /**
   * @returns `true` if no pixel is above the threshold.
   * Run on the output of {@link erase} to find out if an object was erased entirely.
   */
  isEmpty(layer: Layer<T>, options?: IsEmptyOptions): Promise<boolean>;

  /**
   * Reads pixels back. Rejects if the runtime refuses to expose them (cross origin content).
   * @param rect in layer pixels, defaults to the entire layer
   */
  read(layer: Layer<T>, rect?: Rect): Promise<Pixels>;

  /**
   * Writes pixels and damages the layer.
   * @param at top left corner in layer pixels, defaults to the origin
   */
  write(layer: Layer<T>, pixels: Pixels, at?: Point): void;

  /**
   * The runtime lost its resources (WebGL context loss, WebGPU device loss):
   * every layer is blank, masks included.
   * The host has to rebuild them from what it persisted, see {@link read} and {@link write}.
   * @returns disposer
   */
  onLost(listener: () => void): () => void;

  /** Frees every layer created by this compositor. */
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Live preview helper
// ---------------------------------------------------------------------------

/** One layer of the stack that makes the picture. */
export interface StackEntry<T> {
  layer: Layer<T>;
  /**
   * Maps the object space of {@link layer} to the object space of the target:
   * the transform of the object in the scene. Defaults to identity.
   */
  transform?: MatrixInit;
  /** defaults to `1` */
  opacity?: number;
  /**
   * A blend mode of the runtime, for Canvas 2D a `globalCompositeOperation`. Defaults to normal.
   * The blend mode of an erased object goes here and not into its content, see {@link Compositor.erase}.
   */
  blendMode?: string;
}

/**
 * Optional helper for live preview, shipped by a backend
 * for hosts that can't redraw a part of their scene (see {@link Compositor}).
 *
 * When a stroke starts the host draws each run of objects that is not being erased into a layer of its own:
 * everything below the lowest erased object, everything above the topmost one,
 * and whatever sits between two erased objects.
 * These layers don't change during the stroke. The stack is then, bottom to top:
 *
 * ```
 * above      cached, drawn once when the stroke starts
 * object     output of erase, changes on every move
 * effects    output of apply, changes on every move
 * below      cached, drawn once when the stroke starts
 * ```
 *
 * A move costs a draw per entry, limited to the damaged region, whatever the number of objects in the scene.
 * When the stroke ends the host drops the cached layers and goes back to drawing its scene itself.
 */
export interface Presenter<T> {
  /**
   * Rebuilds {@link target} from {@link stack}, bottom to top.
   * A derived pass: only what was damaged in the layers of the stack since the last call for that target is redrawn.
   * @returns the rect of {@link target} that changed, in its pixels, `null` if nothing did
   */
  present(stack: readonly StackEntry<T>[], target: Layer<T>): Rect | null;
}

// ---------------------------------------------------------------------------
// Runtime facing SPI
// ---------------------------------------------------------------------------

/** A texture and its size, without geometry. */
export interface Surface<T> {
  readonly texture: T;
  readonly width: number;
  readonly height: number;
  readonly format: LayerFormat;
}

/**
 * Implemented per runtime. Stateless apart from the textures it allocates.
 *
 * Every `region` is in pixels of the destination, already clipped to it and rounded outward.
 * Every matrix maps pixels of a source to pixels of the destination.
 * Nothing outside of `region` may change.
 *
 * Effects are not part of it: an {@link Effect} draws with the native handles on its own.
 */
export interface Backend<T> {
  /**
   * Whether the backend can resample through a matrix that is not affine in 2D.
   * Canvas 2D can't. The compositor throws before such a matrix reaches a backend that can't.
   */
  readonly projective: boolean;

  createTexture(width: number, height: number, format: LayerFormat): T;
  destroyTexture(texture: T): void;

  clear(dst: Surface<T>, region: Rect): void;

  /**
   * @param opacity scales the alpha of {@link src}, in `0..1`
   * @see MaskOp and {@link StampOp} for the formula of each op
   */
  composite(
    src: Surface<T>,
    dst: Surface<T>,
    op: StampOp,
    srcToDst: Matrix,
    region: Rect,
    opacity: number,
  ): void;

  /**
   * `out = content × (1 − mask.alpha)`
   * The compositor folds several masks into one before calling.
   */
  erase(
    content: Surface<T>,
    contentToOut: Matrix,
    mask: Surface<T>,
    maskToOut: Matrix,
    out: Surface<T>,
    region: Rect,
  ): void;

  /**
   * @returns for each query the highest alpha within `radius` pixels of `point`, in a single read back
   */
  sample(
    queries: readonly { surface: Surface<T>; point: Point; radius: number }[],
  ): Promise<number[]>;

  /** @returns `true` if no pixel of `region` has alpha above `threshold` */
  isEmpty(
    surface: Surface<T>,
    region: Rect,
    threshold: number,
  ): Promise<boolean>;

  read(surface: Surface<T>, region: Rect): Promise<Pixels>;
  write(surface: Surface<T>, pixels: Pixels, at: Point): void;

  /** @returns disposer */
  onLost(listener: () => void): () => void;

  dispose(): void;
}
