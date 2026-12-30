import {
  FabricObject,
  FixedLayout,
  Group,
  GroupProps,
  LayoutManager,
  Path,
  classRegistry,
} from 'fabric';

/**
 * Draws an eraser stroke in progress for a {@link ClippingGroup}.
 * Set by the `EraserBrush` for the duration of a stroke.
 */
export interface ErasingPreview {
  /**
   * The clip path that the object had before the stroke, if the group stands in for it.
   * It is applied as an object of the group would be, without being added to it.
   */
  readonly original?: FabricObject;

  /**
   * Draws what is kept of the object: what committed erasing left, less the stroke in progress.
   * @param ctx blank, with the transform of the group
   * @param drawCommitted draws what committed erasing left
   */
  draw(ctx: CanvasRenderingContext2D, drawCommitted: () => void): void;
}

export class ClippingGroup extends Group {
  static type = 'clipping';

  /**
   * Not serialized.
   * @see ErasingPreview
   */
  preview?: ErasingPreview;

  constructor(objects: FabricObject[], options: Partial<GroupProps>) {
    super(objects, {
      originX: 'center',
      originY: 'center',
      left: 0,
      top: 0,
      layoutManager: new LayoutManager(new FixedLayout()),
      ...options,
    });
  }

  /**
   * Fabric applies whatever this draws to the object before its shadow, opacity and blend mode,
   * which is why erasing goes through here: effects are computed from what is left of the object.
   */
  drawObject(ctx: CanvasRenderingContext2D) {
    const paths: Path[] = [];
    const objects: FabricObject[] = [];
    this._objects.forEach((object) =>
      (object instanceof Path ? paths : objects).push(object),
    );

    const drawCommitted = () => {
      ctx.save();
      ctx.fillStyle = 'black';
      ctx.fillRect(-this.width / 2, -this.height / 2, this.width, this.height);
      ctx.restore();
      paths.forEach((path) => path.render(ctx));
    };

    const { preview } = this;
    if (preview) {
      preview.draw(ctx, drawCommitted);
    } else {
      drawCommitted();
    }

    objects.forEach((object) => {
      object.globalCompositeOperation = object.inverted
        ? 'destination-out'
        : 'source-in';
      object.render(ctx);
    });

    const original = preview?.original;
    if (original) {
      // rendered as an object of the group, see above, and handed back as it was
      const { globalCompositeOperation, group } = original;
      original.globalCompositeOperation = original.inverted
        ? 'destination-out'
        : 'source-in';
      original.group = this;
      try {
        original.render(ctx);
      } finally {
        original.globalCompositeOperation = globalCompositeOperation;
        original.group = group;
      }
    }
  }
}

classRegistry.setClass(ClippingGroup);
