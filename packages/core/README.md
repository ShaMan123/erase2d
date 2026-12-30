# Erase2d Core

The erasing pipeline, without a framework and without a rendering API.

```
out = content × (1 − coverage of masks)
```

- A **layer** is a 2D buffer and where it sits in object space.
- A **mask** is a layer of which only alpha is read: `0` keeps, `1` erases.
  Whatever draws into a mask is the brush.
- An **effect** (shadow, glow, blur...) is computed from what is left of an object, so it runs after erasing.
- **Damage**: a host reports what it drew with `layer.invalidate(rect)`.
  Every pass updates only what depends on it and returns the rect that changed.

The core is implemented once. A runtime plugs in as a `Backend`:
[`@erase2d/canvas2d`](../canvas2d/README.md) is the first, WebGL and WebGPU fit the same interface.

## Quick Start

```bash
npm i @erase2d/core @erase2d/canvas2d --save
```

```typescript
import { createCompositor } from '@erase2d/core';
import { createCanvas2DBackend, shadow } from '@erase2d/canvas2d';

const compositor = createCompositor(createCanvas2DBackend());
const size = { width: 512, height: 512 };

// the object, drawn bare by the host: no shadow, no opacity, no blend mode
const content = compositor.wrapLayer(objectCanvas, { ...size, format: 'rgba' });
// what is erased of it so far
const mask = compositor.createLayer({ ...size, format: 'alpha' });
// the stroke in progress, in pixels of the screen
const stroke = compositor.createLayer({
  width: screen.width,
  height: screen.height,
  format: 'alpha',
  // maps pixels of the layer to the space of the object
  transform: screenToObject,
});
const erased = compositor.createLayer({ ...size, format: 'rgba' });
const shade = compositor.createLayer({ ...size, format: 'rgba' });
const dropShadow = shadow({
  offset: { x: 8, y: 8 },
  sigma: 4,
  color: [0, 0, 0, 0.5],
});

function onPointerMove(drawn: Rect) {
  // the host drew a part of the stroke into `stroke.texture` with the canvas api
  stroke.invalidate(drawn);
  // only what the stroke changed is recomputed
  compositor.erase(content, [{ layer: mask }, { layer: stroke }], erased);
  const changed = compositor.apply(dropShadow, [erased], shade);
  // redraw `changed` of the scene: what is below, `shade`, `erased`, what is above
}

function onPointerUp() {
  compositor.stamp(stroke, mask, 'add');
  compositor.clear(stroke);
}
```

A mask can subtract (`op: 'subtract'`, to restore what was erased) and can be scaled (`opacity`, for a translucent eraser).
Several masks cover what a single one can't: the mask of an object and the masks of its ancestors,
so that a group can be erased while each of its objects still casts a shadow of what is left of it.

Queries read back from the runtime and are asynchronous:
`hitTest` (what is visible at a point, in a single read back for many points),
`isEmpty` (was an object erased entirely), `read` and `write` (persistence, undo).

The interfaces are documented in [`types.ts`](./src/types.ts).

## Writing a backend

Implement `Backend<T>`, where `T` is the native handle of the runtime (a canvas, a `WebGLTexture`, a `GPUTexture`...).
A backend receives resolved matrices and pixel regions and has no geometry logic of its own:
it composites, erases, clears and reads back.

## Not in the core

- Brushes.
- Vector export of erased content (SVG, PDF): masks are raster.
  A host that needs it keeps a vector record next to the mask, as the fabric binding does.
