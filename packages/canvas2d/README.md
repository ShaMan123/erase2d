# Erase2d Canvas 2D

The Canvas 2D backend of [`@erase2d/core`](../core/README.md).
For hosts that render with Canvas 2D: it works on their canvases as they are, without copies.

```bash
npm i @erase2d/core @erase2d/canvas2d --save
```

```typescript
import { createCompositor } from '@erase2d/core';
import { createCanvas2DBackend, shadow } from '@erase2d/canvas2d';

const backend = createCanvas2DBackend();
const compositor = createCompositor(backend);
```

See the [core](../core/README.md#quick-start) for what to do with it.

## Layers

- A layer that is only read (content, a mask) can be anything a canvas can draw: an image, a bitmap, a video frame, a canvas.
- A layer that is written to (the output of a pass, the destination of a stamp) has to be a canvas with a 2D context.

A pass leaves the state of a canvas of the host as it found it, apart from its current path.

## Effects

`shadow(options)` writes the shadow of what is left of an object, without the object.
A host that draws with Canvas 2D can also skip it and draw the output of `erase` with its own `shadowBlur` or `filter`.

## Node

Pass the canvas factory of a canvas library:

```typescript
import { createCanvas } from '@napi-rs/canvas';

const backend = createCanvas2DBackend({ createCanvas });
```

## Limits

- Resampling goes through 2D affine matrices only. The core refuses a perspective matrix for this backend.
- Queries (`hitTest`, `isEmpty`, `read`) read pixels back to the CPU.
- A lost 2D context is reported once it is restored, for the canvases the backend allocated.
