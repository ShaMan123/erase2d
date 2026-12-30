export { createCompositor } from './src/compositor.js';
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
