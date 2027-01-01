import * as THREE from 'three';
import type { WeatherSnapshot } from '../game/types';
import {
  GRID_LATS,
  GRID_LONS,
  GRID_STEP,
  LAT_COUNT,
  LON_COUNT,
  clamp,
  sampleIndex,
} from '../weather/grid';

export const HEATMAP_WIDTH = 720;
export const HEATMAP_HEIGHT = 360;
/** The texture stores temperatures encoded across this symmetric range. */
export const HEATMAP_TEMP_MIN = -60;
export const HEATMAP_TEMP_MAX = 60;

/**
 * Render the live temperature field into a regular 720×360 grid (row 0 is the
 * south edge) using the same bilinear model as pin scoring.
 */
export function buildHeatmapField(snapshot: WeatherSnapshot): Float32Array {
  const field = new Float32Array(HEATMAP_WIDTH * HEATMAP_HEIGHT);
  const temps = snapshot.temps;

  for (let py = 0; py < HEATMAP_HEIGHT; py += 1) {
    const lat = -90 + ((py + 0.5) * 180) / HEATMAP_HEIGHT;
    const clampedLat = clamp(lat, GRID_LATS[0], GRID_LATS[LAT_COUNT - 1]);
    const gy = (clampedLat - GRID_LATS[0]) / GRID_STEP;
    const y0 = Math.min(Math.floor(gy), LAT_COUNT - 1);
    const y1 = Math.min(y0 + 1, LAT_COUNT - 1);
    const fy = y1 === y0 ? 0 : gy - y0;
    const w00 = (1 - fy) * 1;
    const w10 = fy;

    for (let px = 0; px < HEATMAP_WIDTH; px += 1) {
      const lon = -180 + ((px + 0.5) * 360) / HEATMAP_WIDTH;
      const shifted = (((lon - GRID_LONS[0]) % 360) + 360) % 360;
      const gx = shifted / GRID_STEP;
      const x0 = Math.floor(gx) % LON_COUNT;
      const x1 = (x0 + 1) % LON_COUNT;
      const fx = gx - Math.floor(gx);

      const cornerWeights = [
        { index: sampleIndex(y0, x0), weight: w00 * (1 - fx) },
        { index: sampleIndex(y0, x1), weight: w00 * fx },
        { index: sampleIndex(y1, x0), weight: w10 * (1 - fx) },
        { index: sampleIndex(y1, x1), weight: w10 * fx },
      ];

      let total = 0;
      let weight = 0;
      for (const corner of cornerWeights) {
        const raw = temps[corner.index];
        if (typeof raw === 'number' && Number.isFinite(raw) && corner.weight > 0) {
          total += raw * corner.weight;
          weight += corner.weight;
        }
      }
      field[py * HEATMAP_WIDTH + px] = weight > 0 ? total / weight : 0;
    }
  }
  return field;
}

/**
 * Pack temperatures into 16-bit precision across the red/green channels of an
 * RGBA8 texture. This avoids float-texture filtering quirks on mobile GPUs.
 */
export function createHeatmapTexture(snapshot: WeatherSnapshot): THREE.DataTexture {
  const field = buildHeatmapField(snapshot);
  const bytes = new Uint8Array(HEATMAP_WIDTH * HEATMAP_HEIGHT * 4);
  const range = HEATMAP_TEMP_MAX - HEATMAP_TEMP_MIN;

  for (let i = 0; i < field.length; i += 1) {
    const normalised = clamp((field[i] - HEATMAP_TEMP_MIN) / range, 0, 1);
    const quantised = Math.round(normalised * 65535);
    const high = Math.floor(quantised / 256);
    const low = quantised - high * 256;
    const offset = i * 4;
    bytes[offset] = high;
    bytes[offset + 1] = low;
    bytes[offset + 2] = 255;
    bytes[offset + 3] = 255;
  }

  const texture = new THREE.DataTexture(
    bytes,
    HEATMAP_WIDTH,
    HEATMAP_HEIGHT,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.flipY = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}
