import type {
  Backend,
  LayerFormat,
  Matrix,
  Pixels,
  Point,
  Rect,
  StampOp,
  Surface,
} from '@erase2d/core';

export type Canvas = HTMLCanvasElement | OffscreenCanvas;

export type Context2D =
  CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * The native handle of the Canvas 2D backend.
 *
 * - A layer that is only read (content, a mask) can be anything a canvas can draw: an image, a bitmap, a video frame, a canvas.
 * - A layer that is written to (the output of a pass, the destination of a stamp) has to be a canvas with a 2D context.
 *
 * Its size in pixels has to be the size of its layer.
 */
export type Canvas2DTexture = CanvasImageSource;

/**
 * What the backend needs from a canvas that is not the DOM's:
 * the canvases of the canvas libraries for Node fit.
 */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d', options?: any): unknown;
}

export interface Canvas2DBackendOptions {
  /**
   * Allocates the canvases of the backend.
   * Defaults to `OffscreenCanvas` and falls back to a canvas element.
   * Pass it to run where neither exists, in Node with a canvas library for instance.
   */
  createCanvas?: (width: number, height: number) => Canvas | CanvasLike;
}

/** Side of the square that {@link Backend.isEmpty} reads back at a time. */
const TILE = 256;

/** Width at which patches of {@link Backend.sample} wrap to a new row of the read back canvas. */
const ROW = 1024;

/** Past this many pixels a read back gets a canvas of its own so that the shared one stays small. */
const SHARED_READ_BACK_PIXELS = 1024 * 1024;

function defaultCreateCanvas(width: number, height: number): Canvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error(
    'erase2d: no canvas is available in this runtime, pass `createCanvas`',
  );
}

function getContext(
  canvas: Canvas,
  settings?: CanvasRenderingContext2DSettings,
): Context2D | null {
  return (canvas as HTMLCanvasElement).getContext('2d', settings);
}

/**
 * Brings a context that may belong to the host to a known state, limited to {@link region}.
 * To be undone with `restore`.
 *
 * The current path is not part of what a context saves: a pass resets it.
 * A clip that the host left on the context stays on.
 */
function begin(ctx: Context2D, region: Rect) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowColor = 'rgba(0, 0, 0, 0)';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  if ('filter' in ctx) {
    ctx.filter = 'none';
  }
  ctx.imageSmoothingEnabled = true;
  ctx.beginPath();
  ctx.rect(region.x, region.y, region.width, region.height);
  ctx.clip();
}

function draw<T extends Canvas2DTexture>(
  ctx: Context2D,
  { texture, width, height }: Surface<T>,
  toDst: Matrix,
) {
  // the 2D members of a column major 4x4 matrix
  ctx.setTransform(
    toDst[0],
    toDst[1],
    toDst[4],
    toDst[5],
    toDst[12],
    toDst[13],
  );
  ctx.drawImage(texture, 0, 0, width, height);
}

/**
 * A backend for hosts that render with Canvas 2D.
 * It runs anywhere a 2D context exists, see {@link Canvas2DBackendOptions.createCanvas}.
 *
 * The loss of a 2D context is reported by {@link Backend.onLost} once the context is restored:
 * that is when its canvas is blank and can be drawn to again.
 * Only the canvases the backend allocated are watched, a host watches the canvases it wraps.
 */
export function createCanvas2DBackend(
  options: Canvas2DBackendOptions = {},
): Backend<Canvas2DTexture> {
  const createCanvas = (options.createCanvas ?? defaultCreateCanvas) as (
    width: number,
    height: number,
  ) => Canvas;
  const contexts = new WeakMap<object, Context2D>();
  const created = new Set<Canvas>();
  const listeners = new Set<() => void>();

  let readBackCanvas: Canvas | null = null;
  let readBackContext: Context2D | null = null;

  const onRestored = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  function contextOf(texture: Canvas2DTexture): Context2D {
    let ctx = contexts.get(texture);
    if (!ctx) {
      const canvas = texture as Partial<Canvas>;
      const found =
        typeof canvas.getContext === 'function'
          ? getContext(canvas as Canvas)
          : null;
      if (!found) {
        throw new TypeError(
          'erase2d: a layer that is written to has to be a canvas with a 2D context',
        );
      }
      contexts.set(texture, (ctx = found));
    }
    return ctx;
  }

  function release(canvas: Canvas) {
    (canvas as Partial<EventTarget>).removeEventListener?.(
      'contextrestored',
      onRestored,
    );
    // frees the backing store without waiting for the garbage collector
    canvas.width = canvas.height = 0;
  }

  /**
   * @returns a context to read pixels back from, cleared, at least {@link width} × {@link height} pixels.
   * Reading back from the canvas of a layer would move it off the GPU in some browsers.
   */
  function readBack(width: number, height: number): Context2D {
    if (width * height > SHARED_READ_BACK_PIXELS) {
      const ctx = getContext(createCanvas(width, height), {
        willReadFrequently: true,
      })!;
      ctx.imageSmoothingEnabled = false;
      return ctx;
    }
    if (!readBackCanvas || !readBackContext) {
      readBackCanvas = createCanvas(Math.max(width, 1), Math.max(height, 1));
      readBackContext = getContext(readBackCanvas, {
        willReadFrequently: true,
      })!;
    } else if (readBackCanvas.width < width || readBackCanvas.height < height) {
      // resizing clears and resets the context
      const grownWidth = Math.max(readBackCanvas.width, width);
      const grownHeight = Math.max(readBackCanvas.height, height);
      readBackCanvas.width = grownWidth;
      readBackCanvas.height = grownHeight;
    }
    readBackContext.imageSmoothingEnabled = false;
    readBackContext.clearRect(0, 0, width, height);
    return readBackContext;
  }

  /** Copies {@link region} of {@link surface} as is, to ({@link dx}, {@link dy}) of a read back context. */
  function copy(
    ctx: Context2D,
    surface: Surface<Canvas2DTexture>,
    region: Rect,
    dx = 0,
    dy = 0,
  ) {
    const { x, y, width, height } = region;
    ctx.drawImage(surface.texture, x, y, width, height, dx, dy, width, height);
  }

  return {
    projective: false,

    createTexture(width: number, height: number, _format: LayerFormat) {
      // Canvas 2D has no single channel target: an `alpha` layer is a canvas of which only alpha is read.
      const canvas = createCanvas(width, height);
      created.add(canvas);
      (canvas as Partial<EventTarget>).addEventListener?.(
        'contextrestored',
        onRestored,
      );
      return canvas;
    },

    destroyTexture(texture) {
      if (created.delete(texture as Canvas)) {
        release(texture as Canvas);
      }
    },

    clear(dst, region) {
      const ctx = contextOf(dst.texture);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(region.x, region.y, region.width, region.height);
      ctx.restore();
    },

    composite(src, dst, op: StampOp, srcToDst, region, opacity) {
      const ctx = contextOf(dst.texture);
      begin(ctx, region);
      if (op === 'copy') {
        ctx.clearRect(region.x, region.y, region.width, region.height);
      }
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation =
        op === 'subtract' ? 'destination-out' : 'source-over';
      draw(ctx, src, srcToDst);
      ctx.restore();
    },

    erase(content, contentToOut, mask, maskToOut, out, region) {
      const ctx = contextOf(out.texture);
      begin(ctx, region);
      ctx.clearRect(region.x, region.y, region.width, region.height);
      draw(ctx, content, contentToOut);
      ctx.globalCompositeOperation = 'destination-out';
      draw(ctx, mask, maskToOut);
      ctx.restore();
    },

    async sample(queries) {
      // Every query gets a patch of the read back canvas: the pixels within its radius.
      // Patches are laid out in rows and read back at once.
      let cursorX = 0;
      let cursorY = 0;
      let rowHeight = 0;
      let totalWidth = 0;
      const patches = queries.map(({ surface, point, radius }) => {
        const x = Math.max(Math.floor(point.x - radius), 0);
        const y = Math.max(Math.floor(point.y - radius), 0);
        const width =
          Math.min(Math.floor(point.x + radius), surface.width - 1) - x + 1;
        const height =
          Math.min(Math.floor(point.y + radius), surface.height - 1) - y + 1;
        if (width <= 0 || height <= 0) {
          return null;
        }
        if (cursorX > 0 && cursorX + width > ROW) {
          cursorX = 0;
          cursorY += rowHeight;
          rowHeight = 0;
        }
        const patch = { x, y, width, height, dx: cursorX, dy: cursorY };
        cursorX += width;
        rowHeight = Math.max(rowHeight, height);
        totalWidth = Math.max(totalWidth, cursorX);
        return patch;
      });
      const totalHeight = cursorY + rowHeight;
      if (totalWidth === 0 || totalHeight === 0) {
        return queries.map(() => 0);
      }

      const ctx = readBack(totalWidth, totalHeight);
      patches.forEach((patch, i) => {
        if (patch) {
          copy(ctx, queries[i].surface, patch, patch.dx, patch.dy);
        }
      });
      const { data } = ctx.getImageData(0, 0, totalWidth, totalHeight);

      return patches.map((patch, i) => {
        if (!patch) {
          return 0;
        }
        const { point, radius } = queries[i];
        let highest = 0;
        for (let row = 0; row < patch.height; row++) {
          for (let col = 0; col < patch.width; col++) {
            // the distance from the point to the square of the pixel
            const px = patch.x + col;
            const py = patch.y + row;
            const dx = Math.max(px - point.x, 0, point.x - (px + 1));
            const dy = Math.max(py - point.y, 0, point.y - (py + 1));
            if (dx * dx + dy * dy > radius * radius) {
              continue;
            }
            const alpha =
              data[((patch.dy + row) * totalWidth + patch.dx + col) * 4 + 3];
            if (alpha > highest) {
              highest = alpha;
            }
          }
        }
        return highest / 255;
      });
    },

    async isEmpty(surface, region, threshold) {
      const limit = threshold * 255;
      const right = region.x + region.width;
      const bottom = region.y + region.height;
      for (let y = region.y; y < bottom; y += TILE) {
        for (let x = region.x; x < right; x += TILE) {
          const width = Math.min(TILE, right - x);
          const height = Math.min(TILE, bottom - y);
          const ctx = readBack(width, height);
          copy(ctx, surface, { x, y, width, height });
          const { data } = ctx.getImageData(0, 0, width, height);
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > limit) {
              return false;
            }
          }
        }
      }
      return true;
    },

    async read(surface, region): Promise<Pixels> {
      const { width, height } = region;
      const ctx = readBack(width, height);
      copy(ctx, surface, region);
      const { data } = ctx.getImageData(0, 0, width, height);
      if (surface.format === 'rgba') {
        return { width, height, format: 'rgba', data };
      }
      const alpha = new Uint8Array(width * height);
      for (let i = 0; i < alpha.length; i++) {
        alpha[i] = data[i * 4 + 3];
      }
      return { width, height, format: 'alpha', data: alpha };
    },

    write(surface, pixels, at: Point) {
      const ctx = contextOf(surface.texture);
      const image = ctx.createImageData(pixels.width, pixels.height);
      if (pixels.format === 'rgba') {
        image.data.set(pixels.data);
      } else {
        for (let i = 0; i < pixels.data.length; i++) {
          image.data[i * 4 + 3] = pixels.data[i];
        }
      }
      ctx.putImageData(image, at.x, at.y);
    },

    onLost(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      for (const canvas of created) {
        release(canvas);
      }
      created.clear();
      listeners.clear();
      if (readBackCanvas) {
        readBackCanvas.width = readBackCanvas.height = 0;
      }
      readBackCanvas = readBackContext = null;
    },
  };
}
