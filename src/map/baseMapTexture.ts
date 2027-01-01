import * as THREE from 'three';
import { geoEquirectangular, geoGraticule, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { FeatureCollection } from 'geojson';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countriesUrl from 'world-atlas/countries-50m.json?url';

let countriesPromise: Promise<FeatureCollection> | null = null;

/** Fetch and decode the bundled Natural Earth country outlines. */
export function loadCountries(): Promise<FeatureCollection> {
  if (!countriesPromise) {
    countriesPromise = fetch(countriesUrl)
      .then((response) => {
        if (!response.ok) throw new Error('Could not load the world map data.');
        return response.json() as Promise<Topology>;
      })
      .then((topology) => {
        const countries = feature(
          topology,
          topology.objects.countries as GeometryCollection,
        ) as unknown as FeatureCollection;
        return countries;
      })
      .catch((error: unknown) => {
        countriesPromise = null;
        throw error;
      });
  }
  return countriesPromise;
}

const OCEAN_TOP = '#0a1d30';
const OCEAN_BOTTOM = '#05111e';
const LAND_TOP = '#1d3a54';
const LAND_BOTTOM = '#10263a';

function drawEdgeLabels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scale: number,
): void {
  const fontPx = 29 * scale;
  ctx.font = `500 ${fontPx}px "JetBrains Mono Variable", "Courier New", monospace`;
  ctx.fillStyle = 'rgba(157, 190, 216, 0.46)';
  ctx.textBaseline = 'middle';

  const latLabels: Array<[string, number]> = [
    ['60°N', 60],
    ['30°N', 30],
    ['0°', 0],
    ['30°S', -30],
    ['60°S', -60],
  ];
  ctx.textAlign = 'left';
  for (const [label, lat] of latLabels) {
    const y = height * (0.5 - lat / 180);
    const inset = 22 * scale;
    ctx.fillText(label, inset, y - fontPx * 0.72);
    ctx.fillText(label, width - inset - ctx.measureText(label).width, y - fontPx * 0.72);
  }

  const lonLabels: Array<[string, number]> = [
    ['120°W', -120],
    ['60°W', -60],
    ['0°', 0],
    ['60°E', 60],
    ['120°E', 120],
  ];
  ctx.textAlign = 'center';
  for (const [label, lon] of lonLabels) {
    const x = width * ((lon + 180) / 360);
    ctx.fillText(label, x, height - 26 * scale);
  }
}

/**
 * Paint the equirectangular base map (ocean, graticule, countries, edge labels)
 * into a CanvasTexture. d3-geo handles antimeridian clipping and holes.
 */
export function createBaseMapTexture(
  countries: FeatureCollection,
  width = 4096,
): THREE.CanvasTexture {
  const height = width / 2;
  const scale = width / 4096;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.');

  // Ocean
  const ocean = ctx.createLinearGradient(0, 0, 0, height);
  ocean.addColorStop(0, OCEAN_TOP);
  ocean.addColorStop(0.55, '#071827');
  ocean.addColorStop(1, OCEAN_BOTTOM);
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, width, height);

  // A soft pool of light in the north Atlantic keeps the flat ocean from feeling dead.
  const glow = ctx.createRadialGradient(
    width * 0.43,
    height * 0.38,
    0,
    width * 0.43,
    height * 0.38,
    width * 0.42,
  );
  glow.addColorStop(0, 'rgba(36, 96, 138, 0.22)');
  glow.addColorStop(0.55, 'rgba(19, 58, 88, 0.08)');
  glow.addColorStop(1, 'rgba(5, 17, 30, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const projection = geoEquirectangular()
    .scale(width / (2 * Math.PI))
    .translate([width / 2, height / 2])
    .precision(0.15);
  const path = geoPath(projection, ctx);

  // Graticule — visible over open ocean and hidden under land.
  const graticule = geoGraticule().step([30, 30]).extent([
    [-180, -90],
    [180, 90],
  ]);
  ctx.beginPath();
  path(graticule());
  ctx.strokeStyle = 'rgba(132, 178, 214, 0.13)';
  ctx.lineWidth = 1.2 * scale;
  ctx.stroke();

  // A slightly brighter equator.
  ctx.beginPath();
  path({ type: 'LineString', coordinates: [[-180, 0], [180, 0]] });
  ctx.strokeStyle = 'rgba(132, 190, 226, 0.20)';
  ctx.lineWidth = 1.4 * scale;
  ctx.stroke();

  // Land: base fill, then a clipped top-to-bottom gradient, then borders.
  ctx.beginPath();
  path(countries);
  ctx.fillStyle = '#163047';
  ctx.fill();

  ctx.save();
  ctx.clip();
  const landGradient = ctx.createLinearGradient(0, 0, 0, height);
  landGradient.addColorStop(0, LAND_TOP);
  landGradient.addColorStop(0.5, '#18324a');
  landGradient.addColorStop(1, LAND_BOTTOM);
  ctx.fillStyle = landGradient;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // Soft coastal halo, then the country borders themselves.
  ctx.beginPath();
  path(countries);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(92, 164, 214, 0.07)';
  ctx.lineWidth = 5 * scale;
  ctx.stroke();

  ctx.beginPath();
  path(countries);
  ctx.strokeStyle = 'rgba(163, 197, 222, 0.36)';
  ctx.lineWidth = 1.25 * scale;
  ctx.stroke();

  drawEdgeLabels(ctx, width, height, scale);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
