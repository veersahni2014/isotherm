import * as THREE from 'three';
import type { GeoPoint, MatchCell, WeatherSnapshot } from '../game/types';
import { CITY_LABELS, CONTINENT_LABELS } from '../data/places';
import { clamp, clampPinLat, formatTemperature } from '../weather/grid';
import { createBaseMapTexture, loadCountries } from './baseMapTexture';
import { createHeatmapTexture } from './heatmap';
import { heatmapFragmentShader, heatmapVertexShader } from './shaders';
import {
  MAX_FRAME_VIEW_HEIGHT,
  MIN_VIEW_HEIGHT,
  clampViewForInteraction,
  clearMapRect,
  defaultView,
  frameRevealView,
  latLonToScreen as projectLatLon,
  screenToLatLon as unprojectScreen,
  screenToWorld as projectScreen,
  viewsDiffer,
  type HudInsets,
  type PixelRect,
  type ScreenPoint,
  type ViewState,
  type Viewport,
  type WorldPoint,
} from './view';

const REVEAL_DURATION_MS = 1500;
const FRAME_REVEAL_DURATION_MS = 620;
const SETTLE_DURATION_MS = 420;
const HEATMAP_OPACITY = 0.66;
const TAP_THRESHOLD_MOUSE = 5;
const TAP_THRESHOLD_TOUCH = 7;
const PIN_DRAG_THRESHOLD = 4;
const TOUCH_PIN_OFFSET = 26;

export interface RevealPayload {
  target: number;
  guess: GeoPoint | null;
  nearestMatch: MatchCell | null;
  pinReading: number | null;
}

export interface MapSceneOptions {
  onPick: (point: GeoPoint) => void;
}

type LabelKind = 'continent' | 'city';

interface LabelEntry {
  el: HTMLSpanElement;
  lat: number;
  lon: number;
  kind: LabelKind;
}

type Gesture =
  | {
      kind: 'single';
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
      tapEligible: boolean;
      pointerType: string;
    }
  | {
      kind: 'pinch';
      startDist: number;
      anchorWorldX: number;
      anchorWorldY: number;
      startViewHeight: number;
    };

interface PinDrag {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  pointerType: string;
}

function sameRect(a: PixelRect, b: PixelRect): boolean {
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.right - b.right) < 0.5 &&
    Math.abs(a.bottom - b.bottom) < 0.5
  );
}

/**
 * Give the bundled webfont a brief moment to load so the degree labels baked
 * into the base map use it. Never blocks the map for long.
 */
function waitForFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts?.load) return Promise.resolve();
  const load = document.fonts
    .load('500 29px "JetBrains Mono Variable"')
    .then(() => undefined)
    .catch(() => undefined);
  const timeout = new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, 500);
  });
  return Promise.race([load, timeout]);
}

/**
 * Imperative Three.js world map:
 *  - flat equirectangular base map on an orthographic camera
 *  - shader heatmap plane revealed after each guess
 *  - DOM/SVG pins, labels and connectors that stay crisp at every zoom level
 *  - unified pointer input for mouse, touch and pen
 */
export class MapScene {
  private readonly container: HTMLElement;
  private readonly options: MapSceneOptions;
  private readonly listeners = new AbortController();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;

  private readonly heatmapMesh: THREE.Mesh;
  private readonly heatmapGeometry: THREE.PlaneGeometry;
  private readonly heatmapMaterial: THREE.ShaderMaterial;
  private readonly placeholderTexture: THREE.DataTexture;
  private heatmapTexture: THREE.DataTexture | null = null;
  private heatmapKey = '';

  private baseMesh: THREE.Mesh | null = null;
  private baseGeometry: THREE.PlaneGeometry | null = null;
  private baseMaterial: THREE.MeshBasicMaterial | null = null;
  private baseTexture: THREE.CanvasTexture | null = null;

  private readonly overlay: HTMLDivElement;
  private readonly labelsLayer: HTMLDivElement;
  private readonly labels: LabelEntry[] = [];
  private readonly connector: SVGSVGElement;
  private readonly connectorLine: SVGLineElement;
  private readonly pinEl: HTMLDivElement;
  private readonly pinDragEl: HTMLDivElement;
  private readonly pinLabelEl: HTMLSpanElement;
  private readonly matchEl: HTMLDivElement;
  private readonly matchLabelEl: HTMLSpanElement;

  private width = 1;
  private height = 1;
  private aspect = 1;
  private viewHeight = 1.04;
  private centerX = 0;
  private centerY = 0;
  private hasSized = false;
  private hasInteracted = false;

  private pickEnabled = false;
  private revealed = false;
  private pin: GeoPoint | null = null;
  private nearestMatch: MatchCell | null = null;

  private revealSheet: PixelRect | null = null;
  private revealUserMoved = false;
  private viewAnim: {
    from: ViewState;
    to: ViewState;
    start: number;
    duration: number;
  } | null = null;

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private gesture: Gesture | null = null;
  private pinDrag: PinDrag | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private renderScheduled = false;
  private renderHandle = 0;
  private revealAnim: { start: number; duration: number } | null = null;
  private disposed = false;

  private constructor(container: HTMLElement, options: MapSceneOptions) {
    this.container = container;
    this.options = options;

    this.width = Math.max(1, container.clientWidth || window.innerWidth);
    this.height = Math.max(1, container.clientHeight || window.innerHeight);
    this.aspect = this.width / this.height;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'default',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x05111e, 1);
    this.renderer.domElement.className = 'map-canvas';
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    this.camera.position.set(0, 0, 5);

    this.overlay = document.createElement('div');
    this.overlay.className = 'map-overlay';
    this.overlay.setAttribute('aria-hidden', 'true');

    this.labelsLayer = document.createElement('div');
    this.labelsLayer.className = 'map-labels';
    this.overlay.appendChild(this.labelsLayer);
    this.createLabels();

    const svgNs = 'http://www.w3.org/2000/svg';
    this.connector = document.createElementNS(svgNs, 'svg');
    this.connector.setAttribute('class', 'map-connector');
    this.connectorLine = document.createElementNS(svgNs, 'line');
    this.connector.appendChild(this.connectorLine);
    this.overlay.appendChild(this.connector);

    this.pinEl = document.createElement('div');
    this.pinEl.className = 'map-pin';
    this.pinEl.innerHTML = `
      <span class="map-pin__pulse"></span>
      <span class="map-pin__label"></span>
      <div class="map-pin__drag">
        <svg viewBox="0 0 38 50" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id="iso-pin-gradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#ffe08a" />
              <stop offset="55%" stop-color="#ff9a4d" />
              <stop offset="100%" stop-color="#ff5a45" />
            </linearGradient>
          </defs>
          <path d="M19 49.5C19 49.5 36 30 36 19.5C36 9.8 28.4 2 19 2C9.6 2 2 9.8 2 19.5C2 30 19 49.5 19 49.5Z"
                fill="url(#iso-pin-gradient)" stroke="rgba(255,255,255,0.94)" stroke-width="1.6" />
          <circle cx="19" cy="19.5" r="6.4" fill="#0a1624" stroke="rgba(255,255,255,0.88)" stroke-width="1.4" />
        </svg>
      </div>
    `;
    this.pinDragEl = this.pinEl.querySelector('.map-pin__drag') as HTMLDivElement;
    this.pinLabelEl = this.pinEl.querySelector('.map-pin__label') as HTMLSpanElement;
    this.overlay.appendChild(this.pinEl);

    this.matchEl = document.createElement('div');
    this.matchEl.className = 'map-match';
    this.matchEl.innerHTML = `
      <span class="map-match__halo"></span>
      <span class="map-match__ring"></span>
      <span class="map-match__dot"></span>
      <span class="map-match__label"></span>
    `;
    this.matchLabelEl = this.matchEl.querySelector('.map-match__label') as HTMLSpanElement;
    this.overlay.appendChild(this.matchEl);

    this.container.appendChild(this.overlay);

    this.placeholderTexture = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 255]),
      1,
      1,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.placeholderTexture.needsUpdate = true;

    this.heatmapGeometry = new THREE.PlaneGeometry(2, 1);
    this.heatmapMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uField: { value: this.placeholderTexture },
        uOpacity: { value: 0 },
        uReveal: { value: 0 },
        uTarget: { value: 0 },
        uPulse: { value: 0.5 },
      },
      vertexShader: heatmapVertexShader,
      fragmentShader: heatmapFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.heatmapMesh = new THREE.Mesh(this.heatmapGeometry, this.heatmapMaterial);
    this.heatmapMesh.position.z = 0.02;
    this.heatmapMesh.renderOrder = 2;
    this.heatmapMesh.frustumCulled = false;
    this.heatmapMesh.visible = false;
    this.scene.add(this.heatmapMesh);

    this.attachEvents();
    this.resize(this.width, this.height);
  }

  static async create(container: HTMLElement, options: MapSceneOptions): Promise<MapScene> {
    const mapScene = new MapScene(container, options);
    try {
      await mapScene.loadBaseMap();
      return mapScene;
    } catch (error) {
      mapScene.dispose();
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  setSnapshot(snapshot: WeatherSnapshot | null): void {
    if (!snapshot || this.disposed) return;
    const key = `${snapshot.fetchedAt}|${snapshot.dataTime}`;
    if (key === this.heatmapKey && this.heatmapTexture) return;
    const previous = this.heatmapTexture;
    this.heatmapTexture = createHeatmapTexture(snapshot);
    this.heatmapKey = key;
    this.heatmapMaterial.uniforms.uField.value = this.heatmapTexture;
    previous?.dispose();
    if (this.heatmapMesh.visible) this.requestRender();
  }

  setPickEnabled(enabled: boolean): void {
    if (this.pickEnabled === enabled) return;
    this.pickEnabled = enabled;
    if (!enabled && this.pinDrag) this.cancelPinDrag();
    if (!enabled && this.gesture?.kind === 'single') this.gesture.tapEligible = false;
    this.updatePinElement();
  }

  setPin(point: GeoPoint | null): void {
    this.pin = point
      ? { lat: clampPinLat(point.lat), lon: clamp(point.lon, -180, 180) }
      : null;
    this.updatePinElement();
    this.updateConnector();
    this.requestRender();
  }

  /**
   * Laid-out rectangle of the result sheet in viewport pixels. The camera
   * frames the pin and nearest match in the part of the map the sheet leaves
   * clear. Pass null when the sheet unmounts.
   */
  setRevealSheet(rect: PixelRect | null): void {
    if (rect && this.revealSheet && sameRect(rect, this.revealSheet)) return;
    if (!rect && !this.revealSheet) return;
    this.revealSheet = rect ? { ...rect } : null;
    if (rect && this.revealed && !this.revealUserMoved) this.frameReveal();
  }

  showReveal(payload: RevealPayload): void {
    this.revealed = true;
    this.revealUserMoved = false;
    this.viewAnim = null;
    this.pickEnabled = false;
    this.cancelPinDrag();
    if (this.gesture?.kind === 'single') this.gesture.tapEligible = false;

    this.pin = payload.guess
      ? { lat: clampPinLat(payload.guess.lat), lon: clamp(payload.guess.lon, -180, 180) }
      : null;
    this.nearestMatch = payload.nearestMatch;

    this.pinLabelEl.textContent =
      payload.pinReading === null ? '' : formatTemperature(payload.pinReading);
    this.matchLabelEl.textContent = `Closest ${formatTemperature(payload.target)}`;

    this.overlay.classList.add('is-revealed');
    this.updatePinElement();
    this.updateMatchElement();
    this.updateConnector();

    const uniforms = this.heatmapMaterial.uniforms;
    uniforms.uTarget.value = payload.target;
    uniforms.uOpacity.value = 0;
    uniforms.uReveal.value = 0;
    uniforms.uPulse.value = 0.5;

    if (this.heatmapTexture) {
      this.heatmapMesh.visible = true;
      this.revealAnim = { start: performance.now(), duration: REVEAL_DURATION_MS };
      this.requestRender();
    } else {
      this.heatmapMesh.visible = false;
    }

    this.frameReveal();
  }

  clearReveal(): void {
    if (!this.revealed && !this.heatmapMesh.visible) return;
    this.revealed = false;
    this.revealUserMoved = false;
    this.nearestMatch = null;
    this.revealAnim = null;
    this.overlay.classList.remove('is-revealed');
    this.heatmapMesh.visible = false;
    this.updatePinElement();
    this.updateMatchElement();
    this.updateConnector();
    this.requestRender();

    // If reveal framing moved the camera outside the normal play bounds, ease it back.
    const current = this.currentView();
    const settled = clampViewForInteraction(current, current, this.aspect, false);
    this.viewAnim = null;
    if (viewsDiffer(current, settled)) this.animateViewTo(settled, SETTLE_DURATION_MS);
  }

  zoomBy(factor: number): void {
    this.zoomAt(this.width / 2, this.height / 2, factor, true);
  }

  resetView(): void {
    this.hasInteracted = false;
    this.viewAnim = null;
    if (this.revealed) this.revealUserMoved = true;
    this.setView(defaultView(this.aspect));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.abort();
    this.resizeObserver?.disconnect();
    if (this.renderHandle) cancelAnimationFrame(this.renderHandle);
    this.renderScheduled = false;
    this.revealAnim = null;
    this.viewAnim = null;

    this.baseTexture?.dispose();
    this.baseGeometry?.dispose();
    this.baseMaterial?.dispose();
    this.heatmapTexture?.dispose();
    this.placeholderTexture.dispose();
    this.heatmapGeometry.dispose();
    this.heatmapMaterial.dispose();

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
    if (this.overlay.parentNode === this.container) {
      this.container.removeChild(this.overlay);
    }
  }

  // ---------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------

  private async loadBaseMap(): Promise<void> {
    const [countries] = await Promise.all([loadCountries(), waitForFonts()]);
    if (this.disposed) return;

    const maxTextureSize = this.renderer.capabilities.maxTextureSize;
    const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const lowMemory = typeof deviceMemory === 'number' && deviceMemory <= 2;
    const textureWidth = !lowMemory && maxTextureSize >= 4096 ? 4096 : 2048;

    this.baseTexture = createBaseMapTexture(countries, textureWidth);
    this.baseTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.baseGeometry = new THREE.PlaneGeometry(2, 1);
    this.baseMaterial = new THREE.MeshBasicMaterial({ map: this.baseTexture });
    this.baseMesh = new THREE.Mesh(this.baseGeometry, this.baseMaterial);
    this.baseMesh.position.z = 0;
    this.baseMesh.renderOrder = 0;
    this.scene.add(this.baseMesh);
    this.requestRender();
  }

  private createLabels(): void {
    const add = (name: string, lat: number, lon: number, kind: LabelKind): void => {
      const el = document.createElement('span');
      el.className = `map-label map-label--${kind}`;
      if (kind === 'city') {
        const dot = document.createElement('span');
        dot.className = 'map-label__dot';
        el.appendChild(dot);
      }
      const text = document.createElement('span');
      text.className = 'map-label__text';
      text.textContent = name;
      el.appendChild(text);
      this.labelsLayer.appendChild(el);
      this.labels.push({ el, lat, lon, kind });
    };

    for (const place of CONTINENT_LABELS) add(place.name, place.lat, place.lon, 'continent');
    for (const place of CITY_LABELS) add(place.name, place.lat, place.lon, 'city');
  }

  private attachEvents(): void {
    const { signal } = this.listeners;
    const target = this.container;

    target.addEventListener('pointerdown', this.onPointerDown, { signal });
    target.addEventListener('pointermove', this.onPointerMove, { signal });
    target.addEventListener('pointerup', this.onPointerUp, { signal });
    target.addEventListener('pointercancel', this.onPointerCancel, { signal });
    target.addEventListener('wheel', this.onWheel, { passive: false, signal });
    target.addEventListener('contextmenu', this.onContextMenu, { signal });

    this.pinDragEl.addEventListener('pointerdown', this.onPinPointerDown, { signal });
    this.pinDragEl.addEventListener('pointermove', this.onPinPointerMove, { signal });
    this.pinDragEl.addEventListener('pointerup', this.onPinPointerUp, { signal });
    this.pinDragEl.addEventListener('pointercancel', this.onPinPointerUp, { signal });

    window.addEventListener('blur', this.onWindowBlur, { signal });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        this.resize(entry.contentRect.width, entry.contentRect.height);
      });
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', this.onWindowResize, { signal });
    }
  }

  // ---------------------------------------------------------------------------
  // View / camera maths
  // ---------------------------------------------------------------------------

  private resize(width: number, height: number): void {
    if (this.disposed) return;
    const roundedWidth = Math.max(1, Math.round(width));
    const roundedHeight = Math.max(1, Math.round(height));
    if (this.hasSized && roundedWidth === this.width && roundedHeight === this.height) return;

    this.width = roundedWidth;
    this.height = roundedHeight;
    this.aspect = roundedWidth / roundedHeight;
    this.hasSized = true;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(roundedWidth, roundedHeight, false);

    this.viewAnim = null;
    const current = this.currentView();
    if (this.revealed || this.hasInteracted) {
      // Keep the player's (or the reveal framing's) camera, clamped to the new shape.
      this.setView(clampViewForInteraction(current, current, this.aspect, this.revealed));
    } else {
      this.setView(defaultView(this.aspect));
    }
  }

  private viewport(): Viewport {
    return { width: this.width, height: this.height };
  }

  private currentView(): ViewState {
    return { centerX: this.centerX, centerY: this.centerY, viewHeight: this.viewHeight };
  }

  private setView(view: ViewState): void {
    this.centerX = view.centerX;
    this.centerY = view.centerY;
    this.viewHeight = view.viewHeight;
    this.applyView();
  }

  private prefersReducedMotion(): boolean {
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  /** HUD clearance that reveal framing keeps markers out of. Mirrors styles.css. */
  private hudInsets(): HudInsets {
    const { width, height } = this;
    const shortLandscape = height <= 480 && width >= 641;
    if (shortLandscape) return { top: 60, side: 10, bottom: 10 };
    if (width <= 640) return { top: 64, side: 10, bottom: 10 };
    return { top: 66, side: 14, bottom: 12 };
  }

  /** Move the camera so the pin and nearest match are visible clear of the result sheet. */
  private frameReveal(): void {
    if (!this.revealed || !this.revealSheet) return;
    const viewport = this.viewport();
    const clear = clearMapRect(viewport, this.revealSheet, this.hudInsets());
    const target = frameRevealView(viewport, clear, this.pin, this.nearestMatch, this.currentView());
    if (target) this.animateViewTo(target, FRAME_REVEAL_DURATION_MS);
  }

  private animateViewTo(target: ViewState, duration: number): void {
    if (this.prefersReducedMotion() || duration <= 0) {
      this.viewAnim = null;
      this.setView(target);
      return;
    }
    this.viewAnim = { from: this.currentView(), to: target, start: performance.now(), duration };
    this.requestRender();
  }

  /** Any pan, pinch, wheel or button zoom hands the camera back to the player. */
  private onUserViewChange(): void {
    this.viewAnim = null;
    if (this.revealed) this.revealUserMoved = true;
  }

  private applyView(): void {
    if (this.disposed) return;
    const halfW = (this.viewHeight * this.aspect) / 2;
    const halfH = this.viewHeight / 2;
    this.camera.left = this.centerX - halfW;
    this.camera.right = this.centerX + halfW;
    this.camera.top = this.centerY + halfH;
    this.camera.bottom = this.centerY - halfH;
    this.camera.updateProjectionMatrix();
    this.updateOverlayPositions();
    this.requestRender();
  }

  private zoomAt(screenX: number, screenY: number, factor: number, markInteraction: boolean): void {
    const anchor = this.screenToWorld(screenX, screenY);
    const nextHeight = clamp(this.viewHeight * factor, MIN_VIEW_HEIGHT, MAX_FRAME_VIEW_HEIGHT);
    const nextWidth = nextHeight * this.aspect;
    // Keep the world point under the pointer where it was.
    const next: ViewState = {
      centerX: anchor.x - (screenX / this.width - 0.5) * nextWidth,
      centerY: anchor.y - (0.5 - screenY / this.height) * nextHeight,
      viewHeight: nextHeight,
    };
    if (markInteraction) {
      this.hasInteracted = true;
      this.onUserViewChange();
    }
    const current = this.currentView();
    this.setView(clampViewForInteraction(next, current, this.aspect, this.revealed));
  }

  private screenToWorld(screenX: number, screenY: number): WorldPoint {
    return projectScreen(this.currentView(), this.viewport(), screenX, screenY);
  }

  private latLonToScreen(lat: number, lon: number): ScreenPoint {
    return projectLatLon(this.currentView(), this.viewport(), lat, lon);
  }

  private screenToLatLon(screenX: number, screenY: number): GeoPoint {
    const point = unprojectScreen(this.currentView(), this.viewport(), screenX, screenY);
    return { lat: clampPinLat(point.lat), lon: point.lon };
  }

  private localPoint(clientX: number, clientY: number): ScreenPoint {
    const rect = this.container.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  // ---------------------------------------------------------------------------
  // Overlay rendering
  // ---------------------------------------------------------------------------

  private updateOverlayPositions(): void {
    this.updatePinElement();
    this.updateMatchElement();
    this.updateConnector();
    this.updateLabels();
  }

  private updatePinElement(): void {
    const hasPin = this.pin !== null;
    this.pinEl.classList.toggle('is-visible', hasPin);
    this.pinEl.classList.toggle('is-draggable', hasPin && this.pickEnabled && !this.revealed);
    this.pinEl.classList.toggle('is-revealed', this.revealed);
    if (this.pin) {
      const pos = this.latLonToScreen(this.pin.lat, this.pin.lon);
      this.pinEl.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;
    }
  }

  private updateMatchElement(): void {
    const match = this.revealed ? this.nearestMatch : null;
    this.matchEl.classList.toggle('is-visible', match !== null);
    if (match) {
      const pos = this.latLonToScreen(match.lat, match.lon);
      this.matchEl.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;
      // When the nearest match sits just below the pin, the default label above
      // the match would be hidden behind the pin. Flip it below the marker.
      const pinPos = this.pin ? this.latLonToScreen(this.pin.lat, this.pin.lon) : null;
      const closeToPin =
        pinPos !== null && Math.hypot(pos.x - pinPos.x, pos.y - pinPos.y) < 110;
      this.matchEl.classList.toggle('is-label-below', closeToPin && pinPos!.y < pos.y - 4);
    } else {
      this.matchEl.classList.remove('is-label-below');
    }
  }

  private updateConnector(): void {
    const show = this.revealed && this.pin !== null && this.nearestMatch !== null;
    this.connector.classList.toggle('is-visible', show);
    if (!show || !this.pin || !this.nearestMatch) return;
    const a = this.latLonToScreen(this.pin.lat, this.pin.lon);
    const b = this.latLonToScreen(this.nearestMatch.lat, this.nearestMatch.lon);
    this.connectorLine.setAttribute('x1', a.x.toFixed(1));
    this.connectorLine.setAttribute('y1', a.y.toFixed(1));
    this.connectorLine.setAttribute('x2', b.x.toFixed(1));
    this.connectorLine.setAttribute('y2', b.y.toFixed(1));
  }

  private updateLabels(): void {
    this.labelsLayer.classList.toggle('show-cities', this.viewHeight < 0.62);
    for (const label of this.labels) {
      const pos = this.latLonToScreen(label.lat, label.lon);
      label.el.style.transform =
        `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }

  // ---------------------------------------------------------------------------
  // Pointer interaction
  // ---------------------------------------------------------------------------

  private onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private onWindowResize = (): void => {
    this.resize(this.container.clientWidth || window.innerWidth, this.container.clientHeight || window.innerHeight);
  };

  private onWindowBlur = (): void => {
    this.resetGesture();
    this.cancelPinDrag();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();

    try {
      this.container.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail for synthetic or already-released pointers.
    }

    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this.pointers.size === 1) {
      this.gesture = {
        kind: 'single',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
        tapEligible: this.pickEnabled,
        pointerType: event.pointerType,
      };
      return;
    }

    if (this.pointers.size === 2) {
      const [first, second] = [...this.pointers.values()];
      const dx = second.x - first.x;
      const dy = second.y - first.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const midpoint = this.localPoint((first.x + second.x) / 2, (first.y + second.y) / 2);
      const world = this.screenToWorld(midpoint.x, midpoint.y);
      this.gesture = {
        kind: 'pinch',
        startDist: distance,
        anchorWorldX: world.x,
        anchorWorldY: world.y,
        startViewHeight: this.viewHeight,
      };
      this.container.classList.add('is-panning');
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const gesture = this.gesture;
    if (!gesture) return;

    if (gesture.kind === 'pinch') {
      if (this.pointers.size < 2) return;
      event.preventDefault();
      const [first, second] = [...this.pointers.values()];
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const midpoint = this.localPoint((first.x + second.x) / 2, (first.y + second.y) / 2);

      const nextHeight = clamp(
        gesture.startViewHeight * (gesture.startDist / distance),
        MIN_VIEW_HEIGHT,
        MAX_FRAME_VIEW_HEIGHT,
      );
      const nextWidth = nextHeight * this.aspect;
      const next: ViewState = {
        centerX: gesture.anchorWorldX - (midpoint.x / this.width - 0.5) * nextWidth,
        centerY: gesture.anchorWorldY - (0.5 - midpoint.y / this.height) * nextHeight,
        viewHeight: nextHeight,
      };
      const current = this.currentView();
      this.onUserViewChange();
      this.hasInteracted = true;
      this.setView(clampViewForInteraction(next, current, this.aspect, this.revealed));
      return;
    }

    if (gesture.pointerId !== event.pointerId) return;

    if (!gesture.moved) {
      const total = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
      const threshold = gesture.pointerType === 'touch' ? TAP_THRESHOLD_TOUCH : TAP_THRESHOLD_MOUSE;
      if (total < threshold) {
        gesture.lastX = event.clientX;
        gesture.lastY = event.clientY;
        return;
      }
      gesture.moved = true;
      gesture.tapEligible = false;
      this.container.classList.add('is-panning');
    }

    event.preventDefault();
    const dx = event.clientX - gesture.lastX;
    const dy = event.clientY - gesture.lastY;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;

    const next: ViewState = {
      centerX: this.centerX - (dx * this.viewHeight * this.aspect) / this.width,
      centerY: this.centerY + (dy * this.viewHeight) / this.height,
      viewHeight: this.viewHeight,
    };
    const current = this.currentView();
    this.onUserViewChange();
    this.hasInteracted = true;
    this.setView(clampViewForInteraction(next, current, this.aspect, this.revealed));
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.finishPointer(event, false);
  };

  private onPointerCancel = (event: PointerEvent): void => {
    this.finishPointer(event, true);
  };

  private finishPointer(event: PointerEvent, cancelled: boolean): void {
    const id = event.pointerId;
    if (!this.pointers.has(id)) return;

    const gesture = this.gesture;
    this.pointers.delete(id);
    try {
      this.container.releasePointerCapture(id);
    } catch {
      // Ignore capture release failures.
    }

    if (gesture?.kind === 'pinch') {
      if (this.pointers.size === 1) {
        this.beginFollowUpDrag();
      } else if (this.pointers.size === 0) {
        this.gesture = null;
        this.container.classList.remove('is-panning');
      }
      return;
    }

    if (gesture?.kind === 'single' && gesture.pointerId === id) {
      if (!cancelled && !gesture.moved && gesture.tapEligible && this.pickEnabled) {
        const local = this.localPoint(event.clientX, event.clientY);
        this.options.onPick(this.screenToLatLon(local.x, local.y));
      }
    }

    if (this.pointers.size === 0) {
      this.gesture = null;
      this.container.classList.remove('is-panning');
    } else if (this.pointers.size === 1) {
      this.beginFollowUpDrag();
    } else {
      this.gesture = null;
    }
  }

  /** Continue panning with whichever finger remains after a pinch, without treating it as a tap. */
  private beginFollowUpDrag(): void {
    const [remainingId, position] = [...this.pointers.entries()][0];
    this.gesture = {
      kind: 'single',
      pointerId: remainingId,
      startX: position.x,
      startY: position.y,
      lastX: position.x,
      lastY: position.y,
      moved: true,
      tapEligible: false,
      pointerType: 'touch',
    };
    this.container.classList.add('is-panning');
  }

  private resetGesture(): void {
    for (const pointerId of this.pointers.keys()) {
      try {
        this.container.releasePointerCapture(pointerId);
      } catch {
        // Ignore.
      }
    }
    this.pointers.clear();
    this.gesture = null;
    this.container.classList.remove('is-panning');
  }

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1;
    const delta = clamp(event.deltaY * unit, -180, 180);
    const local = this.localPoint(event.clientX, event.clientY);
    this.zoomAt(local.x, local.y, Math.exp(delta * 0.0015), true);
  };

  // ---------------------------------------------------------------------------
  // Pin dragging
  // ---------------------------------------------------------------------------

  private onPinPointerDown = (event: PointerEvent): void => {
    if (!this.pickEnabled || this.revealed || !this.pin) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    this.pinDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      pointerType: event.pointerType,
    };
    try {
      this.pinDragEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore.
    }
  };

  private onPinPointerMove = (event: PointerEvent): void => {
    const drag = this.pinDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();

    if (!drag.moved) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < PIN_DRAG_THRESHOLD) return;
      drag.moved = true;
      this.pinEl.classList.add('is-dragging');
    }

    const local = this.localPoint(event.clientX, event.clientY);
    // On touch screens lift the pin above the fingertip so the tip stays visible.
    const offsetY = drag.pointerType === 'mouse' ? 0 : TOUCH_PIN_OFFSET;
    const point = this.screenToLatLon(local.x, local.y - offsetY);
    this.setPin(point);
    this.options.onPick(point);
  };

  private onPinPointerUp = (event: PointerEvent): void => {
    const drag = this.pinDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      this.pinDragEl.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore.
    }
    this.pinDrag = null;
    this.pinEl.classList.remove('is-dragging');
  };

  private cancelPinDrag(): void {
    if (!this.pinDrag) return;
    try {
      this.pinDragEl.releasePointerCapture(this.pinDrag.pointerId);
    } catch {
      // Ignore.
    }
    this.pinDrag = null;
    this.pinEl.classList.remove('is-dragging');
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  private requestRender(): void {
    if (this.disposed || this.renderScheduled) return;
    this.renderScheduled = true;
    this.renderHandle = requestAnimationFrame(this.renderFrame);
  }

  private renderFrame = (now: number): void => {
    this.renderScheduled = false;
    this.renderHandle = 0;
    if (this.disposed) return;

    let keepAnimating = false;

    if (this.viewAnim) {
      const { from, to, start, duration } = this.viewAnim;
      const progress = clamp((now - start) / duration, 0, 1);
      const eased = 1 - (1 - progress) ** 3;
      // Interpolate zoom geometrically so the camera feels like it flies rather than slides.
      this.viewHeight = from.viewHeight * (to.viewHeight / from.viewHeight) ** eased;
      this.centerX = from.centerX + (to.centerX - from.centerX) * eased;
      this.centerY = from.centerY + (to.centerY - from.centerY) * eased;
      if (progress >= 1) {
        this.viewAnim = null;
        this.centerX = to.centerX;
        this.centerY = to.centerY;
        this.viewHeight = to.viewHeight;
      } else {
        keepAnimating = true;
      }
      this.applyView();
    }

    if (this.revealAnim) {
      const progress = clamp((now - this.revealAnim.start) / this.revealAnim.duration, 0, 1);
      const eased = 1 - (1 - progress) ** 3;
      const fade = clamp(progress / 0.25, 0, 1);
      const smoothFade = fade * fade * (3 - 2 * fade);
      const uniforms = this.heatmapMaterial.uniforms;
      uniforms.uReveal.value = eased;
      uniforms.uOpacity.value = HEATMAP_OPACITY * smoothFade;
      uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(now * 0.008);

      if (progress >= 1) {
        uniforms.uReveal.value = 1;
        uniforms.uOpacity.value = HEATMAP_OPACITY;
        uniforms.uPulse.value = 0.5;
        this.revealAnim = null;
      } else {
        keepAnimating = true;
      }
    }

    this.renderer.render(this.scene, this.camera);
    if (keepAnimating) this.requestRender();
  };
}
