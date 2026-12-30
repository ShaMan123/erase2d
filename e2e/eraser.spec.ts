import { expect, test } from '@playwright/test';
import {
  WHITE,
  capture,
  compare,
  drag,
  expectColor,
  expectDifferent,
  expectSame,
  frames,
  open,
  pixel,
  release,
  through,
  type XY,
} from './util';

/**
 * Every test erases with the pointer and looks at the canvas twice:
 * while the stroke is in progress (the preview) and once it is committed.
 * The committed picture is drawn by fabric from vector paths, so it is the reference for the preview.
 */

const BLUE = [0, 0, 255] as const;
const MAGENTA = [255, 0, 255] as const;
/** `rgba(255, 0, 0, 0.6)` over white */
const SHADOW = [255, 102, 102] as const;

test.describe('preview', () => {
  test('a shadow is cast by what is left of an object', async ({
    page,
  }, testInfo) => {
    await open(page, 'shadow');
    // The circle, its shadow, and its shadow where the stroke is about to cut.
    // The hole is probed to the left: further right the shadow of the upper half shows through it.
    const hole: XY = [150, 150];
    const shadowOfHole: XY = [290, 190];
    const shadowElsewhere: XY = [270, 222];
    expectColor(await pixel(page, hole), [0, 255, 255]);
    expectColor(await pixel(page, shadowOfHole), [...SHADOW]);
    expectColor(await pixel(page, shadowElsewhere), [...SHADOW]);
    await capture(page, 'before', testInfo);

    await drag(page, [
      [110, 150],
      [300, 150],
    ]);
    await capture(page, 'preview', testInfo);
    expectColor(await pixel(page, hole), WHITE);
    expectColor(await pixel(page, shadowOfHole), WHITE);
    expectColor(await pixel(page, shadowElsewhere), [...SHADOW]);
    await expectDifferent(page, 'before', 'preview');

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('an object above is left alone, what is below it is erased', async ({
    page,
  }, testInfo) => {
    await open(page, 'above');
    // magenta at 80% over blue
    expectColor(await pixel(page, [200, 150]), [204, 0, 255]);

    await drag(page, [
      [80, 150],
      [320, 150],
    ]);
    await capture(page, 'preview', testInfo);
    expectColor(await pixel(page, [130, 150]), WHITE);
    // magenta at 80% over white: the blue under it is gone
    expectColor(await pixel(page, [200, 150]), [255, 51, 255]);
    expectColor(await pixel(page, [200, 122]), [204, 0, 255]);
    expectColor(await pixel(page, [130, 110]), [...BLUE]);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');

    const clipPaths = await page.evaluate(() =>
      window.e2e.canvas.getObjects().map(({ clipPath }) => {
        return clipPath instanceof window.e2e.ClippingGroup
          ? clipPath.size()
          : null;
      }),
    );
    expect(clipPaths).toEqual([1, null]);
  });

  test('the leaves of a deep group are erased, each with its own shadow', async ({
    page,
  }, testInfo) => {
    await open(page, 'deep');
    await drag(page, [
      [40, 150],
      [200, 130],
      [360, 160],
    ]);
    await capture(page, 'preview', testInfo);
    // the object of the group that is not erasable
    expectColor(await pixel(page, [200, 140]), [...MAGENTA]);
    expectColor(await pixel(page, [100, 145]), WHITE);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('a group is erased as one, blend modes of its objects included', async ({
    page,
  }, testInfo) => {
    await open(page, 'group');
    await drag(page, [
      [60, 170],
      [340, 130],
    ]);
    await capture(page, 'preview', testInfo);
    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('an inverted eraser restores what was erased', async ({
    page,
  }, testInfo) => {
    await open(page, 'plain');
    await drag(page, [
      [50, 100],
      [350, 200],
    ]);
    await release(page);
    expectColor(await pixel(page, [200, 150]), WHITE);
    await capture(page, 'erased', testInfo);

    await page.evaluate(() => (window.e2e.eraser.inverted = true));
    await drag(page, [
      [60, 200],
      [340, 100],
    ]);
    await capture(page, 'preview', testInfo);
    // where the strokes cross
    expectColor(await pixel(page, [200, 150]), [...BLUE]);
    // erased and not restored
    expectColor(await pixel(page, [140, 130]), WHITE);
    await expectDifferent(page, 'erased', 'preview');

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('a translucent eraser erases in part, evenly where the stroke overlaps itself', async ({
    page,
  }, testInfo) => {
    await open(page, 'plain');
    await page.evaluate(() => (window.e2e.eraser.color = 'rgba(0, 0, 0, 0.5)'));
    // a stroke that crosses itself at (200, 150)
    await drag(page, [
      [100, 150],
      [300, 150],
      [300, 90],
      [200, 90],
      [200, 210],
    ]);
    await capture(page, 'preview', testInfo);
    const half = [128, 128, 255] as const;
    expectColor(await pixel(page, [140, 150]), [...half], 4);
    expectColor(await pixel(page, [200, 150]), [...half], 4);
    expectColor(await pixel(page, [140, 190]), [...BLUE]);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('a zoomed viewport and a rotated, skewed, stroked object', async ({
    page,
  }, testInfo) => {
    await open(page, 'zoom');
    await drag(page, [
      [60, 120],
      [200, 180],
      [340, 150],
    ]);
    await capture(page, 'preview', testInfo);
    await release(page);
    await capture(page, 'committed', testInfo);
    // The object is cached at a higher resolution than the screen,
    // so the edge of the preview is softer than the edge of the path.
    await expectSame(page, 'preview', 'committed', { off: 300 });
  });

  test('an object that already has a clip path', async ({ page }, testInfo) => {
    await open(page, 'clip');
    await drag(page, [
      [50, 150],
      [350, 150],
    ]);
    await capture(page, 'preview', testInfo);
    // out of reach of the shadow of what is left
    expectColor(await pixel(page, [260, 158]), WHITE);
    expectColor(await pixel(page, [260, 110]), [...BLUE]);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('an erasable background and an overlay that ignores the viewport', async ({
    page,
  }, testInfo) => {
    await open(page, 'background');
    await drag(page, [
      [20, 60],
      [200, 150],
      [330, 60],
    ]);
    await capture(page, 'preview', testInfo);
    // the object that is not erasable
    expectColor(await pixel(page, [165, 160]), [...MAGENTA]);
    expectColor(await pixel(page, [60, 80]), WHITE);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed', { off: 60 });
  });

  test('a straight line', async ({ page }, testInfo) => {
    await open(page, 'shadow');
    // Committing drops the point before the last one when it decimates,
    // which moves the start of a straight line: not what this test is about.
    await page.evaluate(() => (window.e2e.eraser.decimate = 0));
    await drag(page, [
      [110, 120],
      [150, 150],
    ]);
    await page.keyboard.down('Shift');
    await through(page, [
      [250, 200],
      [300, 130],
    ]);
    await capture(page, 'preview', testInfo);
    await page.keyboard.up('Shift');
    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });
});

test.describe('while a stroke is in progress', () => {
  test('the object can move and scale', async ({ page }, testInfo) => {
    await open(page, 'plain');
    await drag(page, [
      [50, 100],
      [200, 150],
    ]);
    await page.evaluate(() => {
      const { canvas } = window.e2e;
      const [rect] = canvas.getObjects();
      rect.set({ scaleX: 0.7, angle: 12, left: 220 });
      rect.setCoords();
      canvas.requestRenderAll();
    });
    await frames(page);
    await through(page, [[350, 200]]);
    await capture(page, 'preview', testInfo);
    // the stroke stays where it was drawn
    expectColor(await pixel(page, [200, 150]), WHITE);

    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed');
  });

  test('the viewport can change', async ({ page }, testInfo) => {
    await open(page, 'plain');
    await drag(page, [
      [50, 100],
      [200, 150],
    ]);
    await page.evaluate(() => {
      const { canvas } = window.e2e;
      canvas.setViewportTransform([1.3, 0, 0, 1.3, -40, -70]);
      canvas.requestRenderAll();
    });
    await frames(page);
    await through(page, [[350, 200]]);
    await capture(page, 'preview', testInfo);
    await release(page);
    await capture(page, 'committed', testInfo);
    await expectSame(page, 'preview', 'committed', { off: 60 });
  });

  test('a render by the app shows the same picture', async ({
    page,
  }, testInfo) => {
    await open(page, 'deep');
    await drag(page, [
      [40, 150],
      [200, 130],
      [360, 160],
    ]);
    // drawn by the eraser, a part of the canvas at a time
    await capture(page, 'preview', testInfo);
    await page.evaluate(() => window.e2e.canvas.renderAll());
    await capture(page, 'rendered', testInfo);
    // a blur that is drawn through a clip may round differently
    const diff = await compare(page, 'preview', 'rendered');
    expect(diff.max, JSON.stringify(diff)).toBeLessThanOrEqual(8);
    expect(diff.any, JSON.stringify(diff)).toBeLessThanOrEqual(50);
    await release(page);
  });
});

test.describe('when a stroke ends', () => {
  test('nothing is left behind if erasing is not committed', async ({
    page,
  }, testInfo) => {
    await open(page, 'clip');
    await page.evaluate(() => {
      const { canvas, eraser } = window.e2e;
      (window as any).original = canvas.item(0).clipPath;
      eraser.on('end', (e) => e.preventDefault());
    });
    await capture(page, 'before', testInfo);

    await drag(page, [
      [50, 150],
      [350, 150],
    ]);
    await capture(page, 'preview', testInfo);
    await expectDifferent(page, 'before', 'preview');
    // the object is clipped by a group for the time of the stroke
    expect(
      await page.evaluate(
        () =>
          window.e2e.canvas.item(0).clipPath instanceof
          window.e2e.ClippingGroup,
      ),
    ).toBe(true);

    await release(page);
    await capture(page, 'after', testInfo);
    expect(await compare(page, 'before', 'after')).toEqual({
      off: 0,
      max: 0,
      any: 0,
    });
    expect(
      await page.evaluate(
        () => window.e2e.canvas.item(0).clipPath === (window as any).original,
      ),
    ).toBe(true);
  });

  test('a stroke can be prevented from starting', async ({
    page,
  }, testInfo) => {
    await open(page, 'shadow');
    await page.evaluate(() =>
      window.e2e.eraser.on('start', (e) => e.preventDefault()),
    );
    await capture(page, 'before', testInfo);
    await drag(page, [
      [110, 150],
      [300, 150],
    ]);
    await release(page);
    await capture(page, 'after', testInfo);
    expect((await compare(page, 'before', 'after')).any).toBe(0);
    expect(
      await page.evaluate(() => window.e2e.canvas.item(0).clipPath),
    ).toBeUndefined();
  });

  test('erasing is saved as vector paths and loads back', async ({
    page,
  }, testInfo) => {
    await open(page, 'clip');
    await drag(page, [
      [50, 150],
      [350, 150],
    ]);
    await release(page);
    await capture(page, 'committed', testInfo);

    const saved = await page.evaluate(async () => {
      const { canvas } = window.e2e;
      const json = canvas.toJSON();
      canvas.clear();
      await canvas.loadFromJSON(json);
      canvas.renderAll();
      return json.objects[0].clipPath;
    });
    // the clip path the object had and the path of the eraser
    expect(saved.type).toBe('clipping');
    expect(saved.objects.map(({ type }: { type: string }) => type)).toEqual([
      'Circle',
      'Path',
    ]);
    expect(JSON.stringify(saved)).not.toContain('preview');
    await capture(page, 'loaded', testInfo);
    expect((await compare(page, 'committed', 'loaded')).any).toBe(0);
  });

  test('strokes add up', async ({ page }, testInfo) => {
    await open(page, 'plain');
    for (const y of [100, 150, 200]) {
      await drag(page, [
        [50, y],
        [350, y],
      ]);
      await capture(page, 'preview', testInfo);
      await release(page);
      await capture(page, 'committed', testInfo);
      await expectSame(page, 'preview', 'committed');
    }
    for (const y of [100, 150, 200]) {
      expectColor(await pixel(page, [200, y]), WHITE);
    }
    expectColor(await pixel(page, [200, 125]), [...BLUE]);
    expect(
      await page.evaluate(() => {
        const { clipPath } = window.e2e.canvas.item(0);
        return clipPath instanceof window.e2e.ClippingGroup && clipPath.size();
      }),
    ).toBe(3);
  });
});

test.describe('on a high density screen', () => {
  test.use({ deviceScaleFactor: 2 });

  test('a shadow is cast by what is left of an object, at twice the pixels', async ({
    page,
  }, testInfo) => {
    await open(page, 'shadow');
    expect(
      await page.evaluate(() => window.e2e.canvas.getElement().width),
    ).toBe(800);
    await drag(page, [
      [110, 150],
      [300, 150],
    ]);
    await capture(page, 'preview', testInfo);
    expectColor(await pixel(page, [150, 150]), WHITE);
    expectColor(await pixel(page, [290, 190]), WHITE);
    expectColor(await pixel(page, [270, 222]), [...SHADOW]);

    await release(page);
    await capture(page, 'committed', testInfo);
    // The grid fabric caches the object on is half a pixel off the grid of the screen here,
    // which softens the edge of the preview by up to a quarter of its contrast.
    await expectSame(page, 'preview', 'committed', { off: 1500, max: 80 });
  });
});
