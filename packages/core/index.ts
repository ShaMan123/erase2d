export { createCompositor } from './src/compositor.js';
// The api of version 1, used by the fabric binding until it moves to the compositor.
export * from './src/erase.js';
export {
  IDENTITY,
  invert,
  isAffine2D,
  mapPoint,
  mapRect,
  multiply,
  resolveMatrix,
} from './src/matrix.js';
export { clipToSize, inflate, intersect, roundOut, union } from './src/rect.js';
export type * from './src/types.js';
