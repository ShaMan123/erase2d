/**
 * Deterministic scenes for the browser tests in /e2e: no animation, no network.
 * Open e2e.html?scene=name
 */
import { ClippingGroup, EraserBrush } from '@erase2d/fabric';
import * as fabric from 'fabric';

type Scene = (canvas: fabric.Canvas, eraser: EraserBrush) => void;

const shadow = (offsetX = 40, offsetY = 40, blur = 6) =>
  new fabric.Shadow({ offsetX, offsetY, blur, color: 'rgba(255, 0, 0, 0.6)' });

/** An image without a network request. */
function pattern(width: number, height: number) {
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const ctx = el.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#1b6ec2');
  gradient.addColorStop(1, '#f2c14e');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  for (let x = 20; x < width; x += 60) {
    ctx.fillRect(x, 0, 12, height);
  }
  return el;
}

const scenes: Record<string, Scene> = {
  /** the headline: a shadow is cast by what is left of an object */
  shadow(canvas) {
    canvas.add(
      new fabric.Circle({
        left: 200,
        top: 150,
        radius: 60,
        fill: 'cyan',
        erasable: true,
        shadow: shadow(),
      }),
    );
  },

  /** an object that is not erasable, above one that is */
  above(canvas) {
    canvas.add(
      new fabric.Rect({
        left: 200,
        top: 150,
        width: 200,
        height: 120,
        fill: 'blue',
        erasable: true,
        shadow: shadow(10, 10, 4),
      }),
      new fabric.Rect({
        left: 200,
        top: 150,
        width: 80,
        height: 80,
        fill: 'magenta',
        opacity: 0.8,
        erasable: false,
      }),
    );
  },

  /** `erasable: 'deep'`: the leaves of a group are erased, each with effects of its own */
  deep(canvas) {
    canvas.add(
      new fabric.Group(
        [
          new fabric.Rect({
            left: 120,
            top: 150,
            width: 120,
            height: 120,
            fill: 'blue',
            erasable: true,
            shadow: shadow(12, 12, 4),
          }),
          new fabric.Rect({
            left: 200,
            top: 150,
            width: 60,
            height: 160,
            fill: 'magenta',
            erasable: false,
          }),
          new fabric.Group(
            [
              new fabric.Circle({
                left: 280,
                top: 150,
                radius: 50,
                fill: 'cyan',
                erasable: true,
                shadow: shadow(-14, 14, 0),
              }),
            ],
            { erasable: 'deep', angle: 20 },
          ),
        ],
        {
          erasable: 'deep',
          subTargetCheck: true,
          interactive: true,
          shadow: new fabric.Shadow({
            offsetX: 0,
            offsetY: 30,
            blur: 10,
            color: 'rgba(0, 0, 0, 0.5)',
          }),
        },
      ),
    );
  },

  /** a group that is erased as one */
  group(canvas) {
    canvas.add(
      new fabric.Group(
        [
          new fabric.Rect({
            left: 150,
            top: 150,
            width: 120,
            height: 120,
            fill: 'blue',
          }),
          new fabric.Circle({
            left: 250,
            top: 150,
            radius: 60,
            fill: 'rgba(0, 200, 0, 0.7)',
            globalCompositeOperation: 'multiply',
          }),
        ],
        { erasable: true, shadow: shadow(20, 30, 8), angle: -10 },
      ),
    );
  },

  /** no effects: what is erased shows the background and nothing else */
  plain(canvas) {
    canvas.add(
      new fabric.Rect({
        left: 200,
        top: 150,
        width: 260,
        height: 180,
        fill: 'blue',
        erasable: true,
      }),
    );
  },

  /** zoomed and panned, with a transformed object */
  zoom(canvas) {
    canvas.setViewportTransform([1.6, 0, 0, 1.6, -150, -120]);
    canvas.add(
      new fabric.Rect({
        left: 220,
        top: 170,
        width: 140,
        height: 90,
        fill: 'blue',
        angle: 25,
        skewX: 15,
        scaleX: 1.2,
        stroke: 'black',
        strokeWidth: 6,
        erasable: true,
        shadow: shadow(20, 20, 5),
      }),
    );
  },

  /** an object that already has a clip path */
  clip(canvas) {
    canvas.add(
      new fabric.Rect({
        left: 200,
        top: 150,
        width: 260,
        height: 160,
        fill: 'blue',
        erasable: true,
        shadow: shadow(14, 14, 4),
        clipPath: new fabric.Circle({
          left: -60,
          top: 0,
          radius: 45,
          inverted: true,
        }),
      }),
    );
  },

  /** an erasable background and an erasable overlay that does not move with the viewport */
  background(canvas) {
    canvas.setViewportTransform([1.25, 0, 0, 1.25, -30, -20]);
    canvas.backgroundImage = new fabric.FabricImage(pattern(400, 300), {
      left: 200,
      top: 150,
      erasable: true,
    });
    canvas.overlayVpt = false;
    canvas.overlayImage = new fabric.FabricImage(pattern(120, 80), {
      left: 310,
      top: 60,
      opacity: 0.9,
      erasable: true,
      shadow: shadow(8, 8, 3),
    });
    canvas.add(
      new fabric.Circle({
        left: 150,
        top: 150,
        radius: 40,
        fill: 'magenta',
        erasable: false,
      }),
    );
  },
};

const name = new URLSearchParams(location.search).get('scene') ?? 'shadow';
const canvas = new fabric.Canvas('canvas', {
  width: 400,
  height: 300,
  backgroundColor: 'white',
});
const eraser = new EraserBrush(canvas);
eraser.width = 30;
canvas.freeDrawingBrush = eraser;
canvas.isDrawingMode = true;
scenes[name](canvas, eraser);
canvas.renderAll();

declare global {
  interface Window {
    e2e: {
      canvas: fabric.Canvas;
      eraser: EraserBrush;
      fabric: typeof fabric;
      ClippingGroup: typeof ClippingGroup;
    };
  }
}

window.e2e = { canvas, eraser, fabric, ClippingGroup };
