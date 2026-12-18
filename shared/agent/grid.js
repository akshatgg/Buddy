'use strict';

/**
 * The 0-1000 grid some AIs (Gemini) click on (docs/superpowers/specs/2026-12-17-fast-agent-design.md §8): x from 0
 * (left) to 1000 (right), y from 0 (top) to 1000 (bottom), over the picture. The loop turns every point of a step
 * into the picture's pixels before the risk check, the stale check or the hands see it.
 */

const GRID = 1000;
const GRID_TYPES = ['click_at', 'drag', 'zoom', 'swipe'];

const isGridAction = (action) => GRID_TYPES.includes(action?.type);
const onGrid = (n) => Number.isFinite(n) && n >= 0 && n <= GRID;
const WHY = (type) => `${type}: points must be on the 0-1000 grid.`;

/** Why a step's numbers are not on the grid, or null. Values outside 0-1000 are a bad reply. */
function gridError(action) {
  if (action.type === 'click_at') return onGrid(action.x) && onGrid(action.y) ? null : WHY('click_at');
  if (action.type === 'drag' || action.type === 'swipe') {
    const ok = [action.from, action.to].every((p) => p && onGrid(p.x) && onGrid(p.y));
    return ok ? null : WHY(action.type);
  }
  if (action.type === 'zoom') {
    const ok = onGrid(action.x) && onGrid(action.y) && action.w > 0 && action.h > 0 && onGrid(action.x + action.w) && onGrid(action.y + action.h);
    return ok ? null : WHY('zoom');
  }
  return null;
}

const toPx = (value, size) => Math.min(size - 1, Math.max(0, Math.round((value * size) / GRID)));
const point = (p, size) => ({ x: toPx(p.x, size.width), y: toPx(p.y, size.height) });

/** The step with its grid numbers turned into pixels of a picture `{ width, height }`. Other steps come back as they are. */
function gridToPixels(action, size) {
  if (action.type === 'click_at') return { ...action, ...point(action, size) };
  if (action.type === 'drag' || action.type === 'swipe') return { ...action, from: point(action.from, size), to: point(action.to, size) };
  if (action.type === 'zoom') {
    const at = point(action, size);
    return {
      ...action, ...at,
      w: Math.max(1, Math.min(size.width - at.x, Math.round((action.w * size.width) / GRID))),
      h: Math.max(1, Math.min(size.height - at.y, Math.round((action.h * size.height) / GRID))),
    };
  }
  return action;
}

/** A pixel of the picture as a grid point, for the screen list of a grid AI. */
function pixelsToGrid(x, y, size) {
  const to = (v, edge) => Math.min(GRID, Math.max(0, Math.round((v / edge) * GRID)));
  return { x: to(x, size.width), y: to(y, size.height) };
}

module.exports = { GRID, GRID_TYPES, isGridAction, gridError, gridToPixels, pixelsToGrid };
