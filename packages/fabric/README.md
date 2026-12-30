# Fabric Erase2d

Fabric bindings for erase2d.
Uses `PencilBrush` for the drawing interaction.

- **Selective**: only objects with `erasable` set are erased, objects above and below them are untouched.
- **Effects follow**: the shadow, opacity and blend mode of an object are computed from what is left of it,
  while a stroke is in progress as well as once it is committed.
- **Undo**: an `inverted` brush restores what was erased.
- **Alpha**: the alpha of the brush `color` is the strength of the eraser.
- **Vector**: committed erasing is saved as paths, in JSON and in SVG.

## How it works

Erasing is committed to an object as a path in a `ClippingGroup`, set as its clip path.
Fabric applies a clip path to an object before it draws its shadow, which is what makes effects follow.

While a stroke is in progress nothing is committed.
Each object the stroke reaches is clipped by a `ClippingGroup` that shows the stroke as well,
so fabric renders it exactly as it will once the stroke is committed.
An object that had no `ClippingGroup` gets one for the time of the stroke.
The screen is redrawn by fabric, limited to what changed.

## Caveat

Fabric has clipping limitations that must be worked around in order to support erasing.
I decided not to hack into fabric using prototype mutation to avoid coupling.

This means that an object's clip path is subject to change by `ClippingGroup` when erasing is committed.
It will replace an exiting clip path with `new ClippingGroup([existingClipPath])` if it didn't already so you can expect clip paths to change after their object was erased for the first time.
This has an advantage as well. It allows to clip an object with a number of clip paths simply by adding them to the clipping group so it can be used regardless of erasing.
Best practice might be to use `ClippingGroup` for every clip path. This will keep your object changes to a minimum.

In case you wish to remove the existing clip path but not affect erasing:

```typescript
// check if the object was erased
object.clipPath instanceof ClippingGroup
  ? object.clipPath.remove(
      object.clipPath.item(0) /** the existing clip path is first */
    )
  : delete object.clipPath;
```

### Type Caveat

The `erasable` property is added by this module.
In case typescript fails to augment fabric, update your `tsconfig.ts`:

```json
  ...
  "compilerOptions": {
    "types": ["node_modules/@erase2d/fabric/types"]
  }
```

## Quick Start

```bash
npm i fabric @erase2d/fabric --save
```

```typescript
import { EraserBrush, ClippingGroup } from '@erase2d/fabric';
import { Circle } from 'fabric';

const circle = new Circle({ radius: 50, erasable: true });
canvas.add(circle);

const eraser = new EraserBrush(canvas);
eraser.width = 30;

eraser.on('start', (e) => {
  // inform something
});

eraser.on('end', async (e) => {
  // prevent from committing erasing to the tree
  e.preventDefault();

  const { path, targets } = e.detail;
  const isErased = targets.includes(circle);

  // commit erasing manually
  const pathPerObjectMap = await eraser.commit({ path, targets });

  const committedEraser = circle.clipPath instanceof ClippingGroup;
});

canvas.freeDrawingBrush = eraser;
canvas.isDrawingMode = true;
```

Refer to the [example app](../app/src/Fabric.tsx) for in depth usage.

## Sponsors

<table>
  <tr>
    <td>
      <a
        href="https://rembg.com/?utm_source=erase2d&utm_medium=github_readme&utm_campaign=sponsorship"
      >
        <img
          width="120px"
          height="120px"
          alt="RemBG.com Logo"
          src="https://github.com/user-attachments/assets/25433a27-5758-4c02-8375-649acde37556"
        />
      </a>
    </td>
    <td>
      <b>RemBG Background Remover API</b>
      <br />
      <a
        href="https://www.rembg.com/?utm_source=erase2d&utm_medium=github_readme&utm_campaign=sponsorship"
        >https://www.rembg.com</a
      >
      <br />
      <p width="200px">
        Accurate and affordable background remover API - from 1,90$ per mo
        <br />
      </p>
    </td>
  </tr>
</table>

## Migrating from v1

- A stroke in progress is no longer drawn on the top canvas and no longer composited over the main canvas.
  `effectContext`, `drawEffect()` and the `redraw` event are gone, there is nothing to prevent or to redraw.
- `@erase2d/core` and `@erase2d/canvas2d` are dependencies, they are installed with the package.
- Saved data is unchanged.
- Fixed: erasing a background or an overlay that ignores the viewport (`backgroundVpt`, `overlayVpt` set to `false`)
  was committed to the wrong place when the viewport was zoomed or panned.

## Migrating from fabric@5

The logic has been reworked from the bottom.
`Eraser` has been removed in favor of the leaner `ClippingGroup`.
Replacing the `type` in your data should be enough.

https://github.com/ShaMan123/erase2d/blob/4c9657f8e2d6c20e7274f49a8f8e6d907f9e02e6/src/fabric/ClippingGroup.ts#L11

```diff
- type: 'eraser'
+ type: 'clipping'
```

## Dev

See the main [`README`](../../README.md).
