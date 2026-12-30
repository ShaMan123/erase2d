import { expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type XY = [x: number, y: number];

export type RGB = [r: number, g: number, b: number];

/** What a comparison of two captures of the canvas found. */
export interface Diff {
  /** pixels of which a channel differs by more than 48 levels: more than an edge that moved by a fraction of a pixel */
  off: number;
  /** the largest difference of a channel */
  max: number;
  /** pixels that differ at all */
  any: number;
}

export async function open(page: Page, scene: string) {
  await page.goto(`e2e.html?scene=${scene}`);
  await page.waitForFunction(() => !!window.e2e);
  await frames(page);
}

/** Waits for what was requested to be drawn. */
export async function frames(page: Page, count = 3) {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const next = (left: number) =>
          left ? requestAnimationFrame(() => next(left - 1)) : resolve();
        next(count);
      }),
    count,
  );
}

/** Presses at the first point and drags through the others, without releasing. */
export async function drag(page: Page, points: XY[], steps = 8) {
  const [[x, y], ...rest] = points;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await through(page, rest, steps);
}

/** Continues a drag. */
export async function through(page: Page, points: XY[], steps = 8) {
  for (const [x, y] of points) {
    await page.mouse.move(x, y, { steps });
  }
  await frames(page);
}

/** Releases and waits for erasing to be committed and drawn. */
export async function release(page: Page) {
  await page.mouse.up();
  await frames(page);
}

/** Keeps the pixels of the canvas under {@link name}, in the page, and attaches a screenshot to the report. */
export async function capture(page: Page, name: string, testInfo: TestInfo) {
  await page.evaluate((name) => {
    const el = window.e2e.canvas.getElement();
    const captures = ((window as any).captures ??= {});
    captures[name] = el
      .getContext('2d')!
      .getImageData(0, 0, el.width, el.height);
  }, name);
  const body = await page.locator('canvas.lower-canvas').screenshot();
  await testInfo.attach(name, { body, contentType: 'image/png' });
  // E2E_SHOTS=some/folder keeps the screenshots as files, to look at them
  const folder = process.env.E2E_SHOTS;
  if (folder) {
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, `${testInfo.title.replace(/\W+/g, '-')}.${name}.png`),
      body,
    );
  }
}

export function compare(page: Page, a: string, b: string): Promise<Diff> {
  return page.evaluate(
    ([a, b]) => {
      const { captures } = window as any;
      const first: Uint8ClampedArray = captures[a].data;
      const second: Uint8ClampedArray = captures[b].data;
      const diff = { off: 0, max: 0, any: 0 };
      for (let i = 0; i < first.length; i += 4) {
        const delta = Math.max(
          Math.abs(first[i] - second[i]),
          Math.abs(first[i + 1] - second[i + 1]),
          Math.abs(first[i + 2] - second[i + 2]),
          Math.abs(first[i + 3] - second[i + 3]),
        );
        diff.max = Math.max(diff.max, delta);
        delta > 0 && diff.any++;
        delta > 48 && diff.off++;
      }
      return diff;
    },
    [a, b] as const,
  );
}

/** The color of the canvas at a point, in css pixels. */
export function pixel(page: Page, [x, y]: XY): Promise<RGB> {
  return page.evaluate(
    ([x, y]) => {
      const { canvas } = window.e2e;
      const scale = canvas.getRetinaScaling();
      const [r, g, b] = canvas
        .getContext()
        .getImageData(x * scale, y * scale, 1, 1).data;
      return [r, g, b] as [number, number, number];
    },
    [x, y] as const,
  );
}

/**
 * The preview of a stroke has to look like the stroke once it is committed.
 * The preview is raster and the commit replays a vector path, so edges may differ by a fraction of a pixel.
 * @param off how many pixels may differ by more than that
 * @param max the largest difference a channel of a pixel may have
 */
export async function expectSame(
  page: Page,
  a: string,
  b: string,
  { off = 12, max = 255 }: { off?: number; max?: number } = {},
) {
  const diff = await compare(page, a, b);
  expect(diff.off, JSON.stringify(diff)).toBeLessThanOrEqual(off);
  expect(diff.max, JSON.stringify(diff)).toBeLessThanOrEqual(max);
  return diff;
}

/** Guards against a comparison that passes because nothing was drawn. */
export async function expectDifferent(page: Page, a: string, b: string) {
  const diff = await compare(page, a, b);
  expect(diff.off, JSON.stringify(diff)).toBeGreaterThan(200);
}

export const WHITE: RGB = [255, 255, 255];

export function expectColor(actual: RGB, expected: RGB, tolerance = 3) {
  for (let i = 0; i < 3; i++) {
    expect(
      Math.abs(actual[i] - expected[i]),
      `${actual} is not ${expected}`,
    ).toBeLessThanOrEqual(tolerance);
  }
}
