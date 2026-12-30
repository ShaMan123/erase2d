import type { Rect } from '@erase2d/core';
import * as fabric from 'fabric';
import { FabricObject, Group, Path } from 'fabric';
import { ClippingGroup } from './ClippingGroup.js';
import { Session } from './Session.js';
import { getClipSize } from './util.js';

export type EventDetailMap = {
  start: fabric.TEvent<fabric.TPointerEvent>;
  move: fabric.TEvent<fabric.TPointerEvent>;
  end: {
    path: fabric.Path;
    targets: fabric.FabricObject[];
  };
  cancel: never;
};

export type ErasingEventType = keyof EventDetailMap;

export type ErasingEvent<T extends ErasingEventType> = CustomEvent<
  EventDetailMap[T]
>;

function walk(objects: FabricObject[], path: Path): FabricObject[] {
  return objects.flatMap((object) => {
    if (!object.erasable || !object.intersectsWithObject(path)) {
      return [];
    } else if (object instanceof Group && object.erasable === 'deep') {
      return walk(object.getObjects(), path);
    } else {
      return [object];
    }
  });
}

const assertClippingGroup = (object: fabric.FabricObject) => {
  const curr = object.clipPath;

  if (curr instanceof ClippingGroup) {
    return curr;
  }

  const next = new ClippingGroup([], getClipSize(object));

  if (curr) {
    const { x, y } = curr.translateToOriginPoint(
      new fabric.Point(),
      curr.originX,
      curr.originY
    );
    curr.originX = curr.originY = 'center';
    fabric.util.sendObjectToPlane(
      curr,
      undefined,
      fabric.util.createTranslateMatrix(x, y)
    );
    next.add(curr as FabricObject);
  }

  return (object.clipPath = next);
};

export function commitErasing(
  object: fabric.FabricObject,
  sourceInObjectPlane: fabric.Path
) {
  const clipPath = assertClippingGroup(object);
  clipPath.add(sourceInObjectPlane);
  clipPath.set('dirty', true);
  object.set('dirty', true);
}

export async function eraseObject(
  object: fabric.FabricObject,
  source: fabric.Path
) {
  const clone = await source.clone();
  fabric.util.sendObjectToPlane(clone, undefined, object.calcTransformMatrix());
  commitErasing(object, clone);
  return clone;
}

/**
 * Erases a background or an overlay of a canvas.
 * @param vpt the viewport transform of the canvas if the drawable ignores it
 * (`backgroundVpt`, `overlayVpt` set to `false`), `undefined` otherwise
 */
export async function eraseCanvasDrawable(
  object: fabric.FabricObject,
  vpt: fabric.TMat2D | undefined,
  source: fabric.Path
) {
  const clone = await source.clone();
  // A drawable that ignores the viewport is drawn in the plane of the screen,
  // which is where the viewport transform takes the path from the plane of the scene.
  fabric.util.sendObjectToPlane(clone, vpt, object.calcTransformMatrix());
  commitErasing(object, clone);
  return clone;
}

/**
 * Supports **selective** erasing: only erasable objects are affected by the eraser brush.
 *
 * Supports **{@link inverted}** erasing: the brush can "undo" erasing.
 *
 * Supports **alpha** erasing: setting the alpha channel of the `color` property controls the eraser intensity.
 *
 * While a stroke is in progress it is not drawn over the canvas.
 * Each object it reaches is rendered by fabric as if the stroke was already committed to it, see {@link Session}:
 * its shadow, opacity and blend mode are computed from what is left of it, and objects above it are untouched.
 *
 * After erasing is done the `end` event {@link ErasingEndEvent} is fired, after which erasing will be committed to the tree.
 * @example
 * canvas = new Canvas();
 * const eraser = new EraserBrush(canvas);
 * canvas.freeDrawingBrush = eraser;
 * canvas.isDrawingMode = true;
 * eraser.on('start', (e) => {
 *    console.log('started erasing');
 *    // prevent erasing
 *    e.preventDefault();
 * });
 * eraser.on('end', (e) => {
 *    const { targets: erasedTargets, path } = e.detail;
 *    e.preventDefault(); // prevent erasing being committed to the tree
 *    eraser.commit({ targets: erasedTargets, path }); // commit manually since default was prevented
 * });
 */
export class EraserBrush extends fabric.PencilBrush {
  /**
   * When set to `true` the brush will create a visual effect of undoing erasing
   */
  inverted = false;

  private eventEmitter: EventTarget;
  private active = false;
  /**
   * the stroke in progress
   */
  private session?: Session;
  /**
   * number of points drawn by the last render, see {@link _getDirtyRegion}
   */
  private _renderedPoints = 0;

  constructor(canvas: fabric.Canvas) {
    super(canvas);
    this.eventEmitter = new EventTarget();
  }

  /**
   * @returns disposer make sure to call it to avoid memory leaks
   */
  on<T extends ErasingEventType>(
    type: T,
    cb: (evt: ErasingEvent<T>) => any,
    options?: boolean | AddEventListenerOptions
  ) {
    this.eventEmitter.addEventListener(type, cb as EventListener, options);
    return () =>
      this.eventEmitter.removeEventListener(type, cb as EventListener, options);
  }

  /**
   * @override the stroke is drawn opaque, the alpha of {@link color} is the strength of the eraser
   */
  _setBrushStyles(ctx: CanvasRenderingContext2D = this.canvas.contextTop) {
    super._setBrushStyles(ctx);
    ctx.strokeStyle = 'black';
  }

  /**
   * @override draw the entire stroke into the layer of the {@link session} instead of the top context.
   * Pointer moves render through {@link _renderMove} instead.
   */
  _render(ctx?: CanvasRenderingContext2D): void {
    if (ctx || !this.session) {
      super._render(ctx);
    } else {
      this._renderStroke();
    }
  }

  /**
   * Draws the stroke into the layer of the {@link session}.
   * @param region the part of the layer to draw, in its pixels. Omit to draw all of it.
   */
  private _renderStroke(region?: Rect) {
    const session = this.session!;
    const ctx = session.context;
    const scale = this.canvas.getRetinaScaling();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (region) {
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.width, region.height);
      ctx.clip();
      ctx.clearRect(region.x, region.y, region.width, region.height);
    } else {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this._setBrushStyles(ctx);
    const { shadow } = this;
    if (shadow) {
      const zoom = this.canvas.getZoom() * scale;
      ctx.shadowColor = shadow.color;
      ctx.shadowBlur = shadow.blur * zoom;
      ctx.shadowOffsetX = shadow.offsetX * zoom;
      ctx.shadowOffsetY = shadow.offsetY * zoom;
    }
    // the full path is stroked but only the region is rasterized
    super._render(ctx);
    ctx.restore();
    this._renderedPoints = this['_points'].length;
    session.update(region, region ?? this._getStrokeRegion(0));
  }

  /**
   * The pixel bounds of the part of the path that changed since the last render.
   * The path is smoothed through the midpoints of its points,
   * so adding a point changes the curve from the 2 points before the last rendered one.
   * @returns `undefined` when the entire stroke has to be drawn:
   * a straight line moves its end point instead of adding one, and a shadow is drawn outside of the stroke.
   */
  private _getDirtyRegion(): Rect | undefined {
    if (this['_hasStraightLine'] || this.shadow) {
      return;
    }
    const from = Math.max(0, this._renderedPoints - 3);
    if (from === 0 || this['_points'].length - from < 2) {
      return;
    }
    return this._getStrokeRegion(from);
  }

  /**
   * @returns the pixel bounds of the stroke from the point at index {@link from},
   * `undefined` if that part is not on the canvas
   */
  private _getStrokeRegion(from: number): Rect | undefined {
    const points: fabric.Point[] = this['_points'];
    if (points.length <= from) {
      return;
    }
    const { canvas, shadow } = this;
    const el = canvas.getElement();
    const scale = canvas.getRetinaScaling();
    const t = fabric.util.multiplyTransformMatrices(
      [scale, 0, 0, scale, 0, 0],
      canvas.viewportTransform
    );
    // how far the stroke extends from its points: square caps reach the corners, miter joins up to the miter limit
    const extent = Math.max(
      this.strokeLineCap === 'square' ? Math.SQRT2 : 1,
      this.strokeLineJoin === 'miter' ? this.strokeMiterLimit : 1
    );
    // in pixels, with a margin for antialiasing
    const pad =
      (this.width / 2) *
        extent *
        Math.max(Math.hypot(t[0], t[1]), Math.hypot(t[2], t[3])) +
      2 +
      // what the shadow of the brush adds
      (shadow
        ? (shadow.blur * 1.5 +
            Math.max(Math.abs(shadow.offsetX), Math.abs(shadow.offsetY))) *
          canvas.getZoom() *
          scale
        : 0);
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (let i = from; i < points.length; i++) {
      const { x, y } = fabric.util.transformPoint(points[i], t);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    const x = Math.max(0, Math.floor(minX - pad));
    const y = Math.max(0, Math.floor(minY - pad));
    const width = Math.min(el.width, Math.ceil(maxX + pad)) - x;
    const height = Math.min(el.height, Math.ceil(maxY + pad)) - y;
    if (width <= 0 || height <= 0) {
      return;
    }
    return { x, y, width, height };
  }

  /**
   * Renders the point added by a pointer move:
   * only the part of the path that changed if possible, see {@link _getDirtyRegion}, the entire stroke otherwise.
   */
  private _renderMove() {
    const { session } = this;
    if (!session) {
      return;
    }
    // what is drawn so far is misplaced if the viewport moved
    const moved = session.syncViewport();
    this._renderStroke(moved ? undefined : this._getDirtyRegion());
  }

  private _endSession() {
    if (this.session) {
      this.session.dispose();
      this.session = undefined;
      // objects go back to what is committed
      this.canvas.requestRenderAll();
    }
  }

  /**
   * @override start a {@link Session}
   */
  onMouseDown(
    pointer: fabric.Point,
    context: fabric.TEvent<fabric.TPointerEvent>
  ): void {
    if (
      !this.eventEmitter.dispatchEvent(
        new CustomEvent('start', { detail: context, cancelable: true })
      )
    ) {
      return;
    }

    this.active = true;
    this._endSession();
    this._renderedPoints = 0;
    this.session = new Session(this.canvas, {
      inverted: this.inverted,
      opacity: new fabric.Color(this.color).getAlpha(),
    });

    super.onMouseDown(pointer, context);
  }

  /**
   * @override run if active.
   * Same as {@link fabric.PencilBrush#onMouseMove} except that it renders through {@link _renderMove}.
   */
  onMouseMove(
    pointer: fabric.Point,
    context: fabric.TEvent<fabric.TPointerEvent>
  ): void {
    if (
      !this.active ||
      !this.eventEmitter.dispatchEvent(
        new CustomEvent('move', { detail: context, cancelable: true })
      )
    ) {
      return;
    }
    const { e } = context;
    if (!this.canvas._isMainEvent(e)) {
      return;
    }
    this.drawStraightLine = !!this.straightLineKey && e[this.straightLineKey];
    if (this.limitedToCanvasSize === true && this._isOutSideCanvas(pointer)) {
      return;
    }
    if (this._addPoint(pointer) && this['_points'].length > 1) {
      this._renderMove();
    }
  }

  /**
   * @override run if active, end the {@link Session}
   */
  onMouseUp(context: fabric.TEvent<fabric.TPointerEvent>): boolean {
    this.active && super.onMouseUp(context);
    this.active = false;
    this._endSession();
    return false;
  }

  /**
   * @override {@link fabric.PencilBrush} logic
   */
  convertPointsToSVGPath(points: fabric.Point[]): fabric.util.TSimplePathData {
    return super.convertPointsToSVGPath(
      this.decimate ? this.decimatePoints(points, this.decimate) : points
    );
  }

  /**
   * @override
   */
  createPath(pathData: fabric.util.TSimplePathData) {
    const path = super.createPath(pathData);
    path.set(
      this.inverted
        ? {
            globalCompositeOperation: 'source-over',
            stroke: 'white',
          }
        : {
            globalCompositeOperation: 'destination-out',
            stroke: 'black',
            opacity: new fabric.Color(this.color).getAlpha(),
          }
    );
    return path;
  }

  async commit({
    path,
    targets,
  }: EventDetailMap['end']): Promise<Map<fabric.FabricObject, fabric.Path>> {
    return new Map(
      await Promise.all([
        ...targets.map(async (object) => {
          return [object, await eraseObject(object, path)] as const;
        }),
        ...(
          [
            [
              this.canvas.backgroundImage,
              !this.canvas.backgroundVpt
                ? this.canvas.viewportTransform
                : undefined,
            ],
            [
              this.canvas.overlayImage,
              !this.canvas.overlayVpt
                ? this.canvas.viewportTransform
                : undefined,
            ],
          ] as const
        )
          .filter(([object]) => !!object?.erasable)
          .map(async ([object, vptFlag]) => {
            return [
              object,
              await eraseCanvasDrawable(object as FabricObject, vptFlag, path),
            ] as [fabric.FabricObject, fabric.Path];
          }),
      ])
    );
  }

  /**
   * @override handle events
   */
  _finalizeAndAddPath(): void {
    // The preview ends before the events fire, so that listeners find objects as they are committed.
    this._endSession();
    const points = this['_points'];

    if (points.length < 2) {
      this.eventEmitter.dispatchEvent(
        new CustomEvent('cancel', {
          cancelable: false,
        })
      );
      return;
    }

    const path = this.createPath(this.convertPointsToSVGPath(points));
    const targets = walk(this.canvas.getObjects(), path);

    this.eventEmitter.dispatchEvent(
      new CustomEvent('end', {
        detail: {
          path,
          targets,
        },
        cancelable: true,
      })
    ) && this.commit({ path, targets });

    this.canvas.clearContext(this.canvas.contextTop);
    this.canvas.requestRenderAll();

    this._resetShadow();
  }

  /**
   * Ends a stroke in progress without committing it
   */
  dispose() {
    this.active = false;
    this._endSession();
  }
}
