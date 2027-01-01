import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PORTRAIT_VIEW_HEIGHT,
  FRAME_MIN_VIEW_HEIGHT,
  MAX_FRAME_VIEW_HEIGHT,
  clampView,
  clampViewForInteraction,
  clearMapRect,
  defaultView,
  frameRevealView,
  latLonToScreen,
  latLonToWorld,
  maxInteractiveViewHeight,
  rectContains,
  revealContentBounds,
  screenToLatLon,
  screenToWorld,
  worldToLatLon,
  worldToScreen,
  type PixelRect,
  type ViewState,
  type Viewport,
} from '../src/map/view';

const PHONE: Viewport = { width: 390, height: 844 };
const LANDSCAPE: Viewport = { width: 844, height: 390 };
const DESKTOP: Viewport = { width: 1440, height: 900 };

describe('lat/lon ↔ world', () => {
  it('maps the plane onto −180…180° longitude and −90…90° latitude', () => {
    expect(latLonToWorld(0, 0)).toEqual({ x: 0, y: 0 });
    expect(latLonToWorld(90, 180)).toEqual({ x: 1, y: 0.5 });
    expect(latLonToWorld(-90, -180)).toEqual({ x: -1, y: -0.5 });
    // The poles sit on the top and bottom edges of the 2 × 1 plane, not halfway.
    expect(latLonToWorld(90, 0).y).toBe(0.5);
    expect(worldToLatLon({ x: 0, y: 0.5 })).toEqual({ lat: 90, lon: 0 });
    expect(worldToLatLon({ x: -1, y: -0.25 })).toEqual({ lat: -45, lon: -180 });
  });
});

describe('projection', () => {
  it('puts the equator, poles and antimeridian at the plane edges', () => {
    const view: ViewState = { centerX: 0, centerY: 0, viewHeight: 1 };
    const vp: Viewport = { width: 1000, height: 500 };
    expect(worldToScreen(view, vp, 0, 0)).toEqual({ x: 500, y: 250 });
    expect(latLonToScreen(view, vp, 90, 0)).toEqual({ x: 500, y: 0 });
    expect(latLonToScreen(view, vp, -90, 0)).toEqual({ x: 500, y: 500 });
    expect(latLonToScreen(view, vp, 0, 180)).toEqual({ x: 1000, y: 250 });
    expect(latLonToScreen(view, vp, 0, -180)).toEqual({ x: 0, y: 250 });
    // 45°N is halfway up the northern hemisphere.
    expect(latLonToScreen(view, vp, 45, 0)).toEqual({ x: 500, y: 125 });
  });

  it('round-trips a tapped pixel through the geographic point under it (portrait)', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const x = 140;
    const y = 300;
    const geo = screenToLatLon(view, PHONE, x, y);
    const back = latLonToScreen(view, PHONE, geo.lat, geo.lon);
    expect(back.x).toBeCloseTo(x, 6);
    expect(back.y).toBeCloseTo(y, 6);
    // And the screen position really is the world point the tap resolved to.
    const world = screenToWorld(view, PHONE, x, y);
    expect(world.y).toBeCloseTo(geo.lat / 180, 9);
    expect(world.x).toBeCloseTo(geo.lon / 180, 9);
  });

  it('round-trips through screenToWorld / worldToScreen after panning and zooming', () => {
    const view: ViewState = { centerX: 0.21, centerY: -0.13, viewHeight: 0.42 };
    for (const vp of [PHONE, LANDSCAPE, DESKTOP]) {
      const world = { x: 0.27, y: 0.08 };
      const screen = worldToScreen(view, vp, world.x, world.y);
      const back = screenToWorld(view, vp, screen.x, screen.y);
      expect(back.x).toBeCloseTo(world.x, 9);
      expect(back.y).toBeCloseTo(world.y, 9);
    }
  });

  it('portrait default view: a tap at the vertical centre is on the equator, not at ±45°', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const geo = screenToLatLon(view, PHONE, PHONE.width / 2, PHONE.height / 2);
    expect(geo.lat).toBeCloseTo(0, 6);
    // At the default viewHeight of 1.04 the top of the screen is just past the
    // pole: the raw world point is beyond 90°N and taps clamp to 90°N.
    const rawTop = screenToWorld(view, PHONE, PHONE.width / 2, 0);
    expect(rawTop.y).toBeGreaterThan(0.5);
    expect(screenToLatLon(view, PHONE, PHONE.width / 2, 0).lat).toBe(90);
  });

  it('clamps taps to the pin latitude limit and the map extent', () => {
    const view: ViewState = { centerX: 0, centerY: 0, viewHeight: 2 };
    const top = screenToLatLon(view, LANDSCAPE, 422, 0);
    expect(top.lat).toBe(90);
    const bottom = screenToLatLon(view, LANDSCAPE, 422, 390);
    expect(bottom.lat).toBe(-90);
    const left = screenToLatLon(view, LANDSCAPE, -50, 195);
    expect(left.lon).toBe(-180);
    const right = screenToLatLon(view, LANDSCAPE, 5000, 195);
    expect(right.lon).toBe(180);
  });
});

describe('view clamping', () => {
  it('never lets the camera show empty space above or below the map during normal play', () => {
    // Portrait default view is slightly taller than the map: it must stay centred.
    const portrait = defaultView(PHONE.width / PHONE.height);
    expect(portrait.viewHeight).toBe(DEFAULT_PORTRAIT_VIEW_HEIGHT);
    const aspect = PHONE.width / PHONE.height;
    const clamped = clampView({ centerX: 5, centerY: 0.4, viewHeight: 99 }, aspect);
    expect(clamped.viewHeight).toBe(maxInteractiveViewHeight(aspect));
    const maxCenterX = 1 - (maxInteractiveViewHeight(aspect) * aspect) / 2;
    expect(clamped.centerX).toBeCloseTo(maxCenterX, 9);
    expect(clamped.centerY).toBe(0);

    // Zoomed in: the centre may move up to half a view height short of the poles.
    const zoomed = clampView({ centerX: 0, centerY: 0.9, viewHeight: 0.5 }, 1);
    expect(zoomed.centerY).toBeCloseTo(0.25, 9);
    const zoomedDown = clampView({ centerX: 0, centerY: -0.9, viewHeight: 0.5 }, 1);
    expect(zoomedDown.centerY).toBeCloseTo(-0.25, 9);
  });

  it('lets reveal framing keep its relaxed position while the player pans back inward', () => {
    const aspect = PHONE.width / PHONE.height;
    // Normal bounds for this view: |x| ≤ 0.79, |y| ≤ 0.05. Start outside both.
    const relaxed: ViewState = { centerX: 0.85, centerY: 0.3, viewHeight: 0.9 };
    // Pulling further outward does not move the camera further out.
    const outward = clampViewForInteraction(
      { centerX: 0.95, centerY: 0.6, viewHeight: 0.9 },
      relaxed,
      aspect,
      true,
    );
    expect(outward.centerX).toBeCloseTo(0.85, 9);
    expect(outward.centerY).toBeCloseTo(0.3, 9);
    // Moving back toward the map is allowed.
    const inward = clampViewForInteraction(
      { centerX: 0.6, centerY: 0.1, viewHeight: 0.9 },
      relaxed,
      aspect,
      true,
    );
    expect(inward.centerX).toBeCloseTo(0.6, 9);
    expect(inward.centerY).toBeCloseTo(0.1, 9);
    // Without the relaxed flag the same drag snaps to the normal play bounds.
    const strict = clampViewForInteraction(
      { centerX: 0.6, centerY: 0.1, viewHeight: 0.9 },
      relaxed,
      aspect,
      false,
    );
    expect(strict.centerY).toBeCloseTo(0.05, 9);
    // Zooming out during reveal is capped, not unbounded.
    const zoomedOut = clampViewForInteraction(
      { centerX: 0, centerY: 0.3, viewHeight: 10 },
      relaxed,
      aspect,
      true,
    );
    expect(zoomedOut.viewHeight).toBeCloseTo(1.6, 9);
  });
});

describe('reveal framing', () => {
  const phoneSheet: PixelRect = { left: 0, top: 470, right: 390, bottom: 844 };
  const phoneHud = { top: 64, side: 10, bottom: 10 };

  it('picks the clear map area above a bottom sheet and left of a side panel', () => {
    const phoneClear = clearMapRect(PHONE, phoneSheet, phoneHud);
    expect(phoneClear).toEqual({ left: 10, top: 64, right: 380, bottom: 460 });

    const sideSheet: PixelRect = { left: 464, top: 56, right: 834, bottom: 380 };
    const sideClear = clearMapRect(LANDSCAPE, sideSheet, { top: 60, side: 10, bottom: 10 });
    expect(sideClear).toEqual({ left: 10, top: 60, right: 454, bottom: 380 });

    const desktopSheet: PixelRect = { left: 440, top: 540, right: 1000, bottom: 876 };
    const desktopClear = clearMapRect(DESKTOP, desktopSheet, { top: 66, side: 14, bottom: 12 });
    expect(desktopClear).toEqual({ left: 14, top: 66, right: 1426, bottom: 530 });
  });

  it('does nothing when there is no pin or match to show', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const clear = clearMapRect(PHONE, phoneSheet, phoneHud);
    expect(frameRevealView(PHONE, clear, null, null, view)).toBeNull();
  });

  it('leaves the camera alone when the pin and match are already clear of the sheet', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const clear = clearMapRect(PHONE, phoneSheet, phoneHud);
    // Both points are near the equator: well inside the top half of the screen.
    expect(frameRevealView(PHONE, clear, { lat: 5, lon: 10 }, { lat: 2, lon: 20 }, view)).toBeNull();
  });

  it('frames pin and match inside the area left clear by a phone bottom sheet', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const clear = clearMapRect(PHONE, phoneSheet, phoneHud);
    const pin = { lat: 48.85, lon: 2.35 };
    const match = { lat: 58.5, lon: 62.5 };
    const before = revealContentBounds(view, PHONE, pin, match)!;
    expect(rectContains(clear, before)).toBe(false);

    const target = frameRevealView(PHONE, clear, pin, match, view);
    expect(target).not.toBeNull();
    const after = revealContentBounds(target!, PHONE, pin, match)!;
    expect(rectContains(clear, after)).toBe(true);
    // The framing respects the reveal zoom limits and keeps the result visible.
    expect(target!.viewHeight).toBeGreaterThanOrEqual(FRAME_MIN_VIEW_HEIGHT - 1e-9);
    expect(target!.viewHeight).toBeLessThanOrEqual(MAX_FRAME_VIEW_HEIGHT + 1e-9);
    expect(rectContains(clear, inflate(after, 2))).toBe(true);
  });

  it('frames pin and match in the left area when the sheet is a landscape side panel', () => {
    const view = defaultView(LANDSCAPE.width / LANDSCAPE.height);
    const sheet: PixelRect = { left: 464, top: 56, right: 834, bottom: 380 };
    const clear = clearMapRect(LANDSCAPE, sheet, { top: 60, side: 10, bottom: 10 });
    const pin = { lat: -33.9, lon: 18.4 };
    const match = { lat: 62.5, lon: 77.5 };
    const before = revealContentBounds(view, LANDSCAPE, pin, match)!;
    expect(rectContains(clear, before)).toBe(false);

    const target = frameRevealView(LANDSCAPE, clear, pin, match, view);
    expect(target).not.toBeNull();
    const after = revealContentBounds(target!, LANDSCAPE, pin, match)!;
    expect(rectContains(clear, after)).toBe(true);
  });

  it('frames a pin and match on the far side of the planet (crossing the antimeridian is not required)', () => {
    const view = defaultView(DESKTOP.width / DESKTOP.height);
    const sheet: PixelRect = { left: 440, top: 540, right: 1000, bottom: 876 };
    const clear = clearMapRect(DESKTOP, sheet, { top: 66, side: 14, bottom: 12 });
    const pin = { lat: -70, lon: -170 };
    const match = { lat: 75, lon: 175 };
    const target = frameRevealView(DESKTOP, clear, pin, match, view);
    expect(target).not.toBeNull();
    const after = revealContentBounds(target!, DESKTOP, pin, match)!;
    expect(rectContains(clear, after)).toBe(true);
  });

  it('zooms in to the minimum reveal view when the pin is already on the nearest match', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const clear = clearMapRect(PHONE, phoneSheet, phoneHud);
    // Region under the sheet / off the default view.
    const point = { lat: 62.5, lon: -62.5 };
    const target = frameRevealView(PHONE, clear, point, point, view);
    // In portrait default view lat 62.5 is off the top of the screen, so it must move.
    expect(target).not.toBeNull();
    expect(target!.viewHeight).toBeGreaterThanOrEqual(FRAME_MIN_VIEW_HEIGHT - 1e-9);
    const bounds = revealContentBounds(target!, PHONE, point, point)!;
    expect(rectContains(clear, bounds)).toBe(true);
  });

  it('is deterministic: framing an already framed view is a no-op', () => {
    const view = defaultView(PHONE.width / PHONE.height);
    const clear = clearMapRect(PHONE, phoneSheet, phoneHud);
    const pin = { lat: 35, lon: -20 };
    const match = { lat: 52.5, lon: 45 };
    const first = frameRevealView(PHONE, clear, pin, match, view)!;
    expect(first).not.toBeNull();
    expect(frameRevealView(PHONE, clear, pin, match, first)).toBeNull();
  });
});

function inflate(rect: PixelRect, amount: number): PixelRect {
  return {
    left: rect.left - amount,
    top: rect.top - amount,
    right: rect.right + amount,
    bottom: rect.bottom + amount,
  };
}
