import {
  inflate,
  mapRect,
  type Effect,
  type ShadowOptions,
} from '@erase2d/core';
import type { Canvas, Canvas2DTexture, Context2D } from './backend.js';

/**
 * The shadow of what is left of an object, without the object.
 * Draw the output under the output of `erase`.
 *
 * Several inputs cast a shadow each, composited in order.
 */
export function shadow({
  offset,
  sigma,
  color: [r, g, b, a],
}: ShadowOptions): Effect<Canvas2DTexture> {
  const blur = Math.max(sigma, 0);
  // what a gaussian reaches in practice
  const reach = Math.ceil(blur * 3);
  const color = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;

  return {
    mapDamage(rect) {
      return inflate(
        {
          x: rect.x + offset.x,
          y: rect.y + offset.y,
          width: rect.width,
          height: rect.height,
        },
        reach,
      );
    },

    render(inputs, out, region) {
      const ctx = (out.texture as Canvas).getContext?.('2d') as
        Context2D | null | undefined;
      if (!ctx) {
        throw new TypeError(
          'erase2d: the output of an effect has to be a canvas with a 2D context',
        );
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if ('filter' in ctx) {
        ctx.filter = 'none';
      }
      ctx.imageSmoothingEnabled = true;
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.width, region.height);
      ctx.clip();
      ctx.clearRect(region.x, region.y, region.width, region.height);

      ctx.shadowColor = color;
      ctx.shadowBlur = blur * 2;
      for (const { surface, toOut } of inputs) {
        // A canvas can't draw a shadow without what casts it,
        // so the input is drawn out of sight, to the left of the output, and its shadow is moved back.
        // Shadow offsets are not affected by the transform: they are in pixels of the output.
        const { x, width } = mapRect(toOut, {
          x: 0,
          y: 0,
          width: surface.width,
          height: surface.height,
        });
        const away = Math.ceil(Math.max(x + width, 0)) + 1;
        ctx.shadowOffsetX = offset.x + away;
        ctx.shadowOffsetY = offset.y;
        ctx.setTransform(
          toOut[0],
          toOut[1],
          toOut[4],
          toOut[5],
          toOut[12] - away,
          toOut[13],
        );
        ctx.drawImage(surface.texture, 0, 0, surface.width, surface.height);
      }
      ctx.restore();
    },
  };
}
