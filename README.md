# [Erase2d](https://shaman123.github.io/erase2d/)

A simple erasing tool.

Erasing changes an object, not the finished picture:
its shadow, opacity and blend mode are computed from what is left of it, also while a stroke is in progress.

| Package                                              |                                                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`@erase2d/fabric`](./packages/fabric/README.md)     | Eraser brush for fabric                                                                       |
| [`@erase2d/core`](./packages/core/README.md)         | The compositor: layers, masks, effects and damage tracking. Knows no framework and no runtime |
| [`@erase2d/canvas2d`](./packages/canvas2d/README.md) | Canvas 2D backend for the core, runs in browsers and in Node                                  |

Bindings for other frameworks and backends for other runtimes (WebGL, WebGPU) plug into the core.
Contributions are welcome, ping me in a feature request.

## Dev

Start the [app](./packages/app/README.md). It runs the packages from their sources, no build needed.

```bash
npm run dev
```

Test

```bash
# core and canvas2d, in node
npm test
# fabric, in a browser. Once: npx playwright install chromium
npm run test:e2e
```

The browser tests erase on the scenes of [`e2e.html`](./packages/app/src/e2e.ts)
and compare the canvas while a stroke is in progress with the canvas once it is committed.
`E2E_SHOTS=some/folder npm run test:e2e` keeps the screenshots.

Build the packages, in order

```bash
npm run build
```

[Add workspace](https://docs.npmjs.com/cli/v10/using-npm/workspaces)

```bash
npm init -w ./packages/a
```

## Publish

The packages depend on each other: publish `core`, then `canvas2d`, then `fabric`.

```bash
npm run build
npm -w @erase2d/<package> version <type>
git commit -m "bump <package> package"
npm -w @erase2d/<package> publish
```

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
