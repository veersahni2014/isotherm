import type { GeoPoint } from '../game/types';
import { clamp } from '../weather/grid';

/**
 * Pure camera maths for the flat equirectangular map.
 *
 * World units: the map plane is 2 × 1 and spans −180…180° of longitude and
 * −90…90° of latitude, so world x = lon / 180 and world y = lat / 180.
 * Everything here is framework-free so it can be unit tested without WebGL.
 */

export interface Viewport {
  width: number;
  height: number;
}

export interface ViewState {
  centerX: number;
  centerY: number;
  viewHeight: number;
}

export interface WorldPoint {
  x: number;
  y: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Axis-aligned rectangle in CSS pixels, in viewport coordinates. */
export interface PixelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Extents {
  up: number;
  down: number;
  side: number;
}

export const WORLD_HALF_WIDTH = 1;
export const WORLD_HALF_HEIGHT = 0.5;
export const WORLD_FIT_PADDING = 1.03;
export const MIN_VIEW_HEIGHT = 0.18;
export const DEFAULT_PORTRAIT_VIEW_HEIGHT = 1.04;
/** Reveal framing never zooms in further than this view height… */
export const FRAME_MIN_VIEW_HEIGHT = 0.36;
/** …and never zooms out further than this, so even polar guesses stay on screen. */
export const MAX_FRAME_VIEW_HEIGHT = 4;
const LANDSCAPE_THRESHOLD = 1.25;

/**
 * Screen-space footprint of the reveal markers around their anchor point
 * (mirrors the pin, label, pulse and match ring sizes in styles.css).
 */
export const PIN_EXTENTS: Extents = { up: 92, down: 24, side: 34 };
/** `down` covers the match label when it flips below the marker near the pin. */
export const MATCH_EXTENTS: Extents = { up: 52, down: 46, side: 54 };
export const REVEAL_MARGIN = 8;

export interface HudInsets {
  top: number;
  side: number;
  bottom: number;
}

// ---------------------------------------------------------------------------
// Framing and clamping
// ---------------------------------------------------------------------------

export function defaultView(aspect: number): ViewState {
  if (aspect >= LANDSCAPE_THRESHOLD) {
    // Landscape screens see the whole world, with a little breathing room.
    return {
      centerX: 0,
      centerY: 0,
      viewHeight: Math.max(1, 2 / aspect) * WORLD_FIT_PADDING,
    };
  }
  // Portrait screens start with a readable, taller slice of the map.
  return {
    centerX: aspect < 0.72 ? 0.08 : 0,
    centerY: 0,
    viewHeight: DEFAULT_PORTRAIT_VIEW_HEIGHT,
  };
}

/** The furthest the player can zoom out: the initial full-world view. */
export function maxInteractiveViewHeight(aspect: number): number {
  return Math.max(DEFAULT_PORTRAIT_VIEW_HEIGHT, defaultView(aspect).viewHeight);
}

export function viewWidthOf(viewHeight: number, aspect: number): number {
  return viewHeight * aspect;
}

/**
 * Strict pan bounds: the view stays inside the map, and on an axis where the
 * view is larger than the map (e.g. a zoomed-out landscape screen) it is
 * centred on that axis.
 */
export function strictCenterBounds(aspect: number, viewHeight: number): { x: number; y: number } {
  const width = viewWidthOf(viewHeight, aspect);
  return {
    x: Math.max(0, WORLD_HALF_WIDTH - width / 2),
    y: Math.max(0, WORLD_HALF_HEIGHT - viewHeight / 2),
  };
}

/** Clamp a view for normal play (zooming out stops at the full-world view). */
export function clampView(view: ViewState, aspect: number): ViewState {
  const viewHeight = clamp(view.viewHeight, MIN_VIEW_HEIGHT, maxInteractiveViewHeight(aspect));
  const bounds = strictCenterBounds(aspect, viewHeight);
  return {
    centerX: clamp(view.centerX, -bounds.x, bounds.x),
    centerY: clamp(view.centerY, -bounds.y, bounds.y),
    viewHeight,
  };
}

function clampAxis(next: number, current: number, strictMax: number, relaxedMax: number): number {
  if (Math.abs(next) <= strictMax) return next;
  if (Math.abs(current) > strictMax) {
    // Already outside the normal bounds (reveal framing): allow movement back
    // toward the map, never further away, and never beyond the relaxed limit.
    const movingOutward = Math.sign(next) === Math.sign(current) && Math.abs(next) > Math.abs(current);
    return movingOutward ? current : clamp(next, -relaxedMax, relaxedMax);
  }
  return clamp(next, -strictMax, strictMax);
}

/**
 * Clamp a view produced by a pan, pinch or wheel zoom.
 *
 * During a reveal the camera may legitimately sit outside the normal play
 * bounds so the pin and match clear the result sheet. In that state the player
 * can still pan and zoom, but only back toward the map — the camera never
 * snaps when they grab it.
 */
export function clampViewForInteraction(
  next: ViewState,
  current: ViewState,
  aspect: number,
  relaxed: boolean,
): ViewState {
  const normalMax = maxInteractiveViewHeight(aspect);
  const maxAllowed = Math.max(
    normalMax,
    relaxed ? Math.min(1.6, MAX_FRAME_VIEW_HEIGHT) : Math.min(current.viewHeight, MAX_FRAME_VIEW_HEIGHT),
  );
  const viewHeight = clamp(next.viewHeight, MIN_VIEW_HEIGHT, maxAllowed);
  const strict = strictCenterBounds(aspect, viewHeight);
  const width = viewWidthOf(viewHeight, aspect);
  // During a reveal the camera may sit past the normal bounds (e.g. shifted
  // left so the content clears a right-hand panel). The relaxed box lets the
  // player move freely inside it but never drags the camera further outward.
  const relaxedX = relaxed ? Math.max(strict.x, width / 2) : strict.x;
  const relaxedY = relaxed ? Math.max(strict.y, viewHeight / 2) : strict.y;
  return {
    centerX: clampAxis(next.centerX, current.centerX, strict.x, relaxedX),
    centerY: clampAxis(next.centerY, current.centerY, strict.y, relaxedY),
    viewHeight,
  };
}

export function viewsDiffer(a: ViewState, b: ViewState, epsilon = 1e-4): boolean {
  return (
    Math.abs(a.centerX - b.centerX) > epsilon ||
    Math.abs(a.centerY - b.centerY) > epsilon ||
    Math.abs(a.viewHeight - b.viewHeight) > epsilon
  );
}

// ---------------------------------------------------------------------------
// Coordinate conversions
// ---------------------------------------------------------------------------

export function latLonToWorld(lat: number, lon: number): WorldPoint {
  return { x: lon / 180, y: lat / 180 };
}

export function worldToLatLon(point: WorldPoint): { lat: number; lon: number } {
  return { lat: point.y * 180, lon: point.x * 180 };
}

export function screenToWorld(view: ViewState, viewport: Viewport, x: number, y: number): WorldPoint {
  const width = viewWidthOf(view.viewHeight, viewport.width / viewport.height);
  return {
    x: view.centerX + (x / viewport.width - 0.5) * width,
    y: view.centerY + (0.5 - y / viewport.height) * view.viewHeight,
  };
}

export function worldToScreen(view: ViewState, viewport: Viewport, worldX: number, worldY: number): ScreenPoint {
  const width = viewWidthOf(view.viewHeight, viewport.width / viewport.height);
  return {
    x: ((worldX - view.centerX) / width + 0.5) * viewport.width,
    y: (0.5 - (worldY - view.centerY) / view.viewHeight) * viewport.height,
  };
}

export function latLonToScreen(
  view: ViewState,
  viewport: Viewport,
  lat: number,
  lon: number,
): ScreenPoint {
  const world = latLonToWorld(lat, lon);
  return worldToScreen(view, viewport, world.x, world.y);
}

export function screenToLatLon(view: ViewState, viewport: Viewport, x: number, y: number): GeoPoint {
  const world = screenToWorld(view, viewport, x, y);
  return {
    lat: clamp(world.y * 180, -90, 90),
    lon: clamp(world.x * 180, -180, 180),
  };
}

// ---------------------------------------------------------------------------
// Reveal framing
// ---------------------------------------------------------------------------

function unionRect(a: PixelRect, b: PixelRect): PixelRect {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

function inflateRect(rect: PixelRect, amount: number): PixelRect {
  return {
    left: rect.left - amount,
    top: rect.top - amount,
    right: rect.right + amount,
    bottom: rect.bottom + amount,
  };
}

export function rectContains(outer: PixelRect, inner: PixelRect): boolean {
  return (
    inner.left >= outer.left &&
    inner.right <= outer.right &&
    inner.top >= outer.top &&
    inner.bottom <= outer.bottom
  );
}

/** Screen-space box occupied by the pin and nearest-match markers and labels. */
export function revealContentBounds(
  view: ViewState,
  viewport: Viewport,
  pin: GeoPoint | null,
  match: GeoPoint | null,
): PixelRect | null {
  let rect: PixelRect | null = null;
  const include = (point: GeoPoint, extents: Extents): void => {
    const p = latLonToScreen(view, viewport, point.lat, point.lon);
    const next: PixelRect = {
      left: p.x - extents.side,
      right: p.x + extents.side,
      top: p.y - extents.up,
      bottom: p.y + extents.down,
    };
    rect = rect ? unionRect(rect, next) : next;
  };
  if (pin) include(pin, PIN_EXTENTS);
  if (match) include(match, MATCH_EXTENTS);
  return rect;
}

/**
 * The largest HUD-safe rectangle of the viewport that the result sheet does
 * not cover. The sheet can sit at the bottom (phone/tablet/desktop card) or on
 * the right (short landscape); the biggest free side wins.
 */
export function clearMapRect(
  viewport: Viewport,
  sheet: PixelRect | null,
  hud: HudInsets,
  gap = 10,
): PixelRect {
  const safe: PixelRect = {
    left: hud.side,
    top: hud.top,
    right: Math.max(hud.side, viewport.width - hud.side),
    bottom: Math.max(hud.top, viewport.height - hud.bottom),
  };
  if (!sheet) return safe;

  const candidates: PixelRect[] = [
    { left: safe.left, top: safe.top, right: safe.right, bottom: Math.min(safe.bottom, sheet.top - gap) },
    { left: safe.left, top: Math.max(safe.top, sheet.bottom + gap), right: safe.right, bottom: safe.bottom },
    { left: safe.left, top: safe.top, right: Math.min(safe.right, sheet.left - gap), bottom: safe.bottom },
    { left: Math.max(safe.left, sheet.right + gap), top: safe.top, right: safe.right, bottom: safe.bottom },
  ];

  let best: PixelRect | null = null;
  let bestArea = 0;
  for (const candidate of candidates) {
    const width = candidate.right - candidate.left;
    const height = candidate.bottom - candidate.top;
    if (width <= 0 || height <= 0) continue;
    const area = width * height;
    if (area > bestArea) {
      bestArea = area;
      best = candidate;
    }
  }
  return best ?? safe;
}

/**
 * Work out where the camera should move once a round is revealed so that the
 * pin, its reading label, the nearest-match marker and the connector are all
 * visible in `clear` (the part of the map not covered by the result sheet).
 *
 * Returns null when the camera can stay where it is: either the content is
 * already fully visible, or there is nothing to frame.
 */
export function frameRevealView(
  viewport: Viewport,
  clear: PixelRect,
  pin: GeoPoint | null,
  match: GeoPoint | null,
  current: ViewState,
  tolerance = 2,
): ViewState | null {
  if (!pin && !match) return null;
  const { width: W, height: H } = viewport;
  const clearW = clear.right - clear.left;
  const clearH = clear.bottom - clear.top;
  if (W <= 0 || H <= 0 || clearW < 80 || clearH < 80) return null;

  // Already fully visible above the sheet? Leave the camera where the player left it.
  const bounds = revealContentBounds(current, viewport, pin, match);
  if (bounds && rectContains(clear, inflateRect(bounds, -tolerance))) return null;

  const points: Array<{ world: WorldPoint; extents: Extents }> = [];
  if (pin) points.push({ world: latLonToWorld(pin.lat, pin.lon), extents: PIN_EXTENTS });
  if (match) points.push({ world: latLonToWorld(match.lat, match.lon), extents: MATCH_EXTENTS });

  const xs = points.map((point) => point.world.x);
  const ys = points.map((point) => point.world.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;

  const sidePad = Math.max(...points.map((point) => point.extents.side));
  const topPad = Math.max(...points.map((point) => point.extents.up));
  const bottomPad = Math.max(...points.map((point) => point.extents.down));

  const usableW = clearW - 2 * REVEAL_MARGIN - 2 * sidePad;
  const usableH = clearH - 2 * REVEAL_MARGIN - topPad - bottomPad;
  if (usableW <= 8 || usableH <= 8) return null;

  // Pixels per world unit needed to fit the spanned distance plus the marker
  // footprints inside the clear rectangle.
  const fitW = spanX > 1e-9 ? usableW / spanX : Infinity;
  const fitH = spanY > 1e-9 ? usableH / spanY : Infinity;
  const minScale = H / MAX_FRAME_VIEW_HEIGHT;
  const maxScale = H / FRAME_MIN_VIEW_HEIGHT;
  const scale = clamp(Math.min(fitW, fitH), minScale, maxScale);
  const viewHeight = H / scale;
  const aspect = W / H;
  const width = viewWidthOf(viewHeight, aspect);

  // Centre the padded content box inside the clear rectangle.
  const boxCenterX = (minX + maxX) / 2;
  const boxCenterY = (minY + maxY) / 2 + (topPad - bottomPad) / (2 * scale);
  const clearCenterX = (clear.left + clear.right) / 2;
  const clearCenterY = (clear.top + clear.bottom) / 2;
  const cx = boxCenterX - (clearCenterX / W - 0.5) * width;
  const cy = boxCenterY + (clearCenterY / H - 0.5) * viewHeight;

  // Keep the map on screen. If a view is narrower than the world the camera
  // may not look past the map's edges; if it is wider (zoomed out to fit a
  // long reveal), the camera may shift so the content clears a side sheet as
  // long as the map's centre stays in view.
  const maxCx =
    width <= 2 * WORLD_HALF_WIDTH
      ? strictCenterBounds(aspect, viewHeight).x
      : Math.max(strictCenterBounds(aspect, viewHeight).x, width / 2);
  const maxCy = viewHeight <= 2 * WORLD_HALF_HEIGHT ? WORLD_HALF_HEIGHT : viewHeight / 2;
  return {
    centerX: clamp(cx, -maxCx, maxCx),
    centerY: clamp(cy, -maxCy, maxCy),
    viewHeight,
  };
}
