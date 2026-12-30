import { createCanvas2DBackend, type Canvas2DTexture } from '@erase2d/canvas2d';
import {
  clipToSize,
  createCompositor,
  intersect,
  mapRect,
  union,
  type Backend,
  type Compositor,
  type Layer,
  type MaskOp,
  type MatrixInit,
  type Rect,
} from '@erase2d/core';
import {
  Group,
  iMatrix,
  Point,
  util,
  type Canvas,
  type FabricObject,
  type TMat2D,
} from 'fabric';
import { ClippingGroup, type ErasingPreview } from './ClippingGroup.js';
import { getClipSize } from './util.js';

type Texture = Canvas2DTexture;

const toMatrixInit = ([a, b, c, d, e, f]: TMat2D): MatrixInit => ({
  a,
  b,
  c,
  d,
  e,
  f,
});

const contextOf = (layer: Layer<Texture>) =>
  (layer.texture as HTMLCanvasElement).getContext('2d')!;

/** An object that the stroke may erase. */
interface Candidate {
  object: FabricObject;
  /**
   * `true` for a background or an overlay that does not move with the viewport:
   * it is drawn in the plane of the screen, not in the plane of the scene.
   */
  fixed: boolean;
}

/** How far a redraw has to reach past what changed, in pixels of the screen. */
interface Reach {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The visible erasable leaves of a tree. */
function findTargets(objects: FabricObject[]): FabricObject[] {
  return objects.flatMap((object) => {
    if (!object.erasable || object.isNotVisible()) {
      return [];
    } else if (object instanceof Group && object.erasable === 'deep') {
      return findTargets(object.getObjects());
    } else {
      return [object];
    }
  });
}

/**
 * The preview of one object.
 *
 * It keeps a mask of what is kept of the object on the pixel grid that fabric caches the object on,
 * and updates it only where the stroke changed.
 */
class TargetPreview implements ErasingPreview {
  private layers?: {
    key: string;
    /** opaque, what erasing takes away from */
    solid: Layer<Texture>;
    /** coverage of committed erasing */
    committed: Layer<Texture>;
    /** the result: what is kept */
    keep: Layer<Texture>;
  };

  constructor(
    private readonly session: Session,
    private readonly owner: FabricObject,
    private readonly group: ClippingGroup,
    private readonly candidate: Candidate,
    /** set when {@link group} was created for the stroke */
    readonly original: FabricObject | undefined,
    private readonly temporary: boolean,
  ) {
    group.preview = this;
    if (temporary) {
      owner.clipPath = group;
    }
    this.touch();
  }

  /** Has fabric draw the object again. */
  touch() {
    this.group.set('dirty', true);
    // reaches the ancestors of the object as well
    this.owner.set('dirty', true);
  }

  draw(ctx: CanvasRenderingContext2D, drawCommitted: () => void) {
    const { width, height } = ctx.canvas;
    try {
      this.drawKept(ctx, drawCommitted);
    } catch (error) {
      // Geometry that can't be composited, an object scaled to nothing for instance:
      // the stroke is not previewed for this object.
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.restore();
      drawCommitted();
    }
  }

  private drawKept(ctx: CanvasRenderingContext2D, drawCommitted: () => void) {
    const { compositor, live, op, opacity } = this.session;
    // The pixel grid is whatever fabric hands over: the size of the canvas and how the group maps to it.
    const { width, height } = ctx.canvas;
    const toPixels = ctx.getTransform();
    const { a, b, c, d, e, f } = toPixels;
    const key = [width, height, a, b, c, d, e, f, this.group.size()].join();

    let { layers } = this;
    if (!layers || layers.key !== key) {
      this.disposeLayers();
      const create = () =>
        compositor.createLayer({ width, height, format: 'alpha' });
      layers = this.layers = {
        key,
        solid: create(),
        committed: create(),
        keep: create(),
      };

      const solid = contextOf(layers.solid);
      solid.fillRect(0, 0, width, height);
      layers.solid.invalidate();

      // Committed erasing is drawn as what it keeps, in order. Coverage is what it does not keep.
      drawCommitted();
      const committed = contextOf(layers.committed);
      committed.fillRect(0, 0, width, height);
      committed.globalCompositeOperation = 'destination-out';
      committed.drawImage(ctx.canvas, 0, 0);
      committed.globalCompositeOperation = 'source-over';
      layers.committed.invalidate();

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.restore();
    }

    // Where the grid sits in the scene. It moves with the object, also during the stroke.
    const fromPixels = toPixels.inverse();
    const transform = toMatrixInit(
      util.multiplyTransformMatrixArray([
        this.session.planeToScene(this.candidate),
        this.owner.calcTransformMatrix(),
        this.group.calcOwnMatrix(),
        [
          fromPixels.a,
          fromPixels.b,
          fromPixels.c,
          fromPixels.d,
          fromPixels.e,
          fromPixels.f,
        ],
      ]),
    );
    layers.solid.setTransform(transform);
    layers.committed.setTransform(transform);
    layers.keep.setTransform(transform);

    compositor.erase(
      layers.solid,
      [{ layer: layers.committed }, { layer: live, op, opacity }],
      layers.keep,
    );

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layers.keep.texture, 0, 0);
    ctx.restore();
  }

  private disposeLayers() {
    const { layers } = this;
    if (layers) {
      layers.solid.dispose();
      layers.committed.dispose();
      layers.keep.dispose();
      this.layers = undefined;
    }
  }

  detach() {
    const { group, owner } = this;
    this.disposeLayers();
    if (group.preview === this) {
      group.preview = undefined;
    }
    // A group that erasing was committed to in the meantime is the clip path of the object by now.
    if (this.temporary && owner.clipPath === group && group.size() === 0) {
      owner.clipPath = this.original;
    }
    this.touch();
  }
}

/**
 * What lives for the duration of a stroke.
 *
 * The brush draws the stroke into {@link live}.
 * Each object the stroke reaches gets a {@link ClippingGroup} that shows it,
 * so that fabric renders the object as if the stroke was committed: shadow, opacity and blend mode included.
 * The screen is redrawn by fabric, limited to what changed.
 */
export class Session {
  readonly compositor: Compositor<Texture>;
  /** The stroke, opaque, in pixels of the screen. */
  readonly live: Layer<Texture>;
  readonly context: CanvasRenderingContext2D;
  readonly op: MaskOp;
  readonly opacity: number;

  private readonly backend: Backend<Texture>;
  private readonly candidates: Candidate[];
  private readonly previews = new Map<FabricObject, TargetPreview>();
  private readonly disposers: VoidFunction[];
  /** maps the scene to pixels of the screen */
  private viewport?: TMat2D;
  /** what has to be redrawn, in pixels of the screen */
  private damage: Rect | null = null;
  private frame = 0;
  private rendering = false;

  constructor(
    readonly canvas: Canvas,
    {
      inverted,
      opacity,
    }: {
      /** restore instead of erase */
      inverted: boolean;
      /** strength of the eraser, `0..1` */
      opacity: number;
    },
  ) {
    this.backend = createCanvas2DBackend();
    this.compositor = createCompositor(this.backend);
    const { width, height } = canvas.getElement();
    this.live = this.compositor.createLayer({ width, height, format: 'alpha' });
    this.context = contextOf(this.live);
    this.op = inverted ? 'subtract' : 'add';
    // restoring is not gradual, see `EraserBrush.createPath`
    this.opacity = inverted ? 1 : opacity;
    this.syncViewport();

    this.candidates = findTargets(canvas.getObjects()).map((object) => ({
      object,
      fixed: false,
    }));
    for (const [object, moves] of [
      [canvas.backgroundImage, canvas.backgroundVpt],
      [canvas.overlayImage, canvas.overlayVpt],
    ] as const) {
      if (object?.erasable && !object.isNotVisible()) {
        this.candidates.push({ object, fixed: !moves });
      }
    }

    this.disposers = [
      canvas.on('after:render', ({ ctx }) => {
        if (!this.rendering && ctx === canvas.getContext()) {
          // the entire canvas was just drawn
          this.damage = null;
        }
      }),
    ];
  }

  /**
   * Places {@link live} in the scene.
   * @returns `true` if the viewport changed since the last call: what is drawn in {@link live} is misplaced
   */
  syncViewport(): boolean {
    const scale = this.canvas.getRetinaScaling();
    const viewport = util.multiplyTransformMatrices(
      [scale, 0, 0, scale, 0, 0],
      this.canvas.viewportTransform,
    );
    if (this.viewport?.every((value, i) => value === viewport[i])) {
      return false;
    }
    this.viewport = viewport;
    this.live.setTransform(toMatrixInit(util.invertTransform(viewport)));
    return true;
  }

  /** Maps the plane an object is drawn in to the scene. */
  planeToScene({ fixed }: Candidate): TMat2D {
    return fixed
      ? util.invertTransform(this.canvas.viewportTransform)
      : iMatrix;
  }

  /**
   * To be called after drawing into {@link live}.
   * @param region what changed, in pixels of {@link live}. Omit if all of it did.
   * @param reach the part of {@link live} that the stroke covers
   */
  update(region: Rect | undefined, reach: Rect | undefined) {
    this.live.invalidate(region);

    const area = region ?? reach;
    const sceneArea = area && mapRect(this.live.transform, area);
    const grow: Reach = { left: 0, top: 0, right: 0, bottom: 0 };
    for (const candidate of this.candidates) {
      const { object } = candidate;
      let preview = this.previews.get(object);
      const hit =
        !!sceneArea && !!intersect(sceneArea, this.boundsOf(candidate));
      if (!preview && hit) {
        preview = this.attach(candidate);
      }
      if (preview && (hit || !region)) {
        preview.touch();
        this.addShadowReach(object, grow);
      }
    }

    const { width, height } = this.live;
    this.damage = region
      ? union(this.damage, {
          x: region.x - grow.left,
          y: region.y - grow.top,
          width: region.width + grow.left + grow.right,
          height: region.height + grow.top + grow.bottom,
        })
      : { x: 0, y: 0, width, height };
    if (!this.frame) {
      this.frame = util.requestAnimFrame(this.flush);
    }
  }

  private attach(candidate: Candidate) {
    const { object } = candidate;
    const current = object.clipPath;
    const existing = current instanceof ClippingGroup ? current : undefined;
    const preview = new TargetPreview(
      this,
      object,
      existing ?? new ClippingGroup([], getClipSize(object)),
      candidate,
      existing ? undefined : (current as FabricObject | undefined),
      !existing,
    );
    this.previews.set(object, preview);
    return preview;
  }

  /** The bounds of an object in the scene, without its shadow. */
  private boundsOf(candidate: Candidate): Rect {
    const { width, height } = getClipSize(candidate.object);
    const transform = util.multiplyTransformMatrices(
      this.planeToScene(candidate),
      candidate.object.calcTransformMatrix(),
    );
    const bounds = util.makeBoundingBoxFromPoints(
      [
        new Point(-width / 2, -height / 2),
        new Point(width / 2, -height / 2),
        new Point(width / 2, height / 2),
        new Point(-width / 2, height / 2),
      ].map((point) => point.transform(transform)),
    );
    return {
      x: bounds.left,
      y: bounds.top,
      width: bounds.width,
      height: bounds.height,
    };
  }

  /**
   * Erasing an object changes its shadow and the shadows of its ancestors:
   * grows {@link reach} by how far they fall from what changed.
   */
  private addShadowReach(object: FabricObject, reach: Reach) {
    const [scaleX, , , scaleY] = this.viewport!;
    for (
      let each: FabricObject | undefined = object;
      each;
      each = each.parent
    ) {
      const { shadow } = each;
      if (!shadow) {
        continue;
      }
      // the same math as fabric uses to set the shadow of a context
      const scaling = shadow.nonScaling
        ? new Point(1, 1)
        : each.getObjectScaling();
      const blur =
        (shadow.blur *
          (Math.abs(scaleX) + Math.abs(scaleY)) *
          (scaling.x + scaling.y)) /
        4;
      // a canvas blurs a shadow with a sigma of half its blur, 3 sigma is what it reaches
      const spread = Math.ceil(blur * 1.5) + 1;
      const x = shadow.offsetX * scaleX * scaling.x;
      const y = shadow.offsetY * scaleY * scaling.y;
      reach.left = Math.max(reach.left, spread - x);
      reach.right = Math.max(reach.right, spread + x);
      reach.top = Math.max(reach.top, spread - y);
      reach.bottom = Math.max(reach.bottom, spread + y);
    }
  }

  /** Redraws what changed on the screen, once per frame. */
  private flush = () => {
    this.frame = 0;
    const { canvas } = this;
    // whole pixels: a clip that cuts through a pixel blends what is drawn in it with what was there
    const damage =
      this.damage &&
      clipToSize(this.damage, this.live.width, this.live.height);
    this.damage = null;
    if (!damage) {
      return;
    }
    // `renderAll` cancels a render that the app requested, so the app's render has to win:
    // it draws the entire canvas, the damage included.
    // Fabric keeps the handle of that request in a protected field.
    const requested = (canvas as unknown as { nextRenderHandle?: unknown })
      .nextRenderHandle;
    if (requested) {
      return;
    }
    if (requested !== 0) {
      // not the fabric this was written for: can't tell, so draw it all
      canvas.requestRenderAll();
      return;
    }

    const ctx = canvas.getContext();
    const transform = ctx.getTransform();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(damage.x, damage.y, damage.width, damage.height);
    ctx.clip();
    ctx.setTransform(transform);
    this.rendering = true;
    try {
      canvas.renderAll();
    } finally {
      this.rendering = false;
      ctx.restore();
    }
  };

  dispose() {
    if (this.frame) {
      util.cancelAnimFrame(this.frame);
      this.frame = 0;
    }
    this.disposers.forEach((dispose) => dispose());
    this.previews.forEach((preview) => preview.detach());
    this.previews.clear();
    this.compositor.dispose();
    this.backend.dispose();
  }
}
