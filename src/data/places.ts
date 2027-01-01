import type { GeoPoint } from '../game/types';

export interface PlaceLabel extends GeoPoint {
  name: string;
}

/** Broad orientation labels, shown at every zoom level. */
export const CONTINENT_LABELS: PlaceLabel[] = [
  { name: 'North America', lat: 47, lon: -103 },
  { name: 'South America', lat: -17, lon: -60 },
  { name: 'Europe', lat: 52, lon: 16 },
  { name: 'Africa', lat: 4, lon: 21 },
  { name: 'Asia', lat: 43, lon: 88 },
  { name: 'Oceania', lat: -25, lon: 134 },
  { name: 'Antarctica', lat: -78, lon: 20 },
];

/** Major reference cities. They appear once the map is zoomed in a little. */
export const CITY_LABELS: PlaceLabel[] = [
  { name: 'Reykjavík', lat: 64.1466, lon: -21.9426 },
  { name: 'London', lat: 51.5072, lon: -0.1276 },
  { name: 'Paris', lat: 48.8566, lon: 2.3522 },
  { name: 'Madrid', lat: 40.4168, lon: -3.7038 },
  { name: 'Berlin', lat: 52.52, lon: 13.405 },
  { name: 'Rome', lat: 41.9028, lon: 12.4964 },
  { name: 'Stockholm', lat: 59.3293, lon: 18.0686 },
  { name: 'Istanbul', lat: 41.0082, lon: 28.9784 },
  { name: 'Moscow', lat: 55.7558, lon: 37.6173 },
  { name: 'Casablanca', lat: 33.5731, lon: -7.5898 },
  { name: 'Cairo', lat: 30.0444, lon: 31.2357 },
  { name: 'Lagos', lat: 6.5244, lon: 3.3792 },
  { name: 'Nairobi', lat: -1.2921, lon: 36.8219 },
  { name: 'Cape Town', lat: -33.9249, lon: 18.4241 },
  { name: 'Johannesburg', lat: -26.2041, lon: 28.0473 },
  { name: 'Dubai', lat: 25.2048, lon: 55.2708 },
  { name: 'Mumbai', lat: 19.076, lon: 72.8777 },
  { name: 'Delhi', lat: 28.6139, lon: 77.209 },
  { name: 'Bangkok', lat: 13.7563, lon: 100.5018 },
  { name: 'Singapore', lat: 1.3521, lon: 103.8198 },
  { name: 'Jakarta', lat: -6.2088, lon: 106.8456 },
  { name: 'Beijing', lat: 39.9042, lon: 116.4074 },
  { name: 'Shanghai', lat: 31.2304, lon: 121.4737 },
  { name: 'Seoul', lat: 37.5665, lon: 126.978 },
  { name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
  { name: 'Sydney', lat: -33.8688, lon: 151.2093 },
  { name: 'Auckland', lat: -36.8485, lon: 174.7633 },
  { name: 'Anchorage', lat: 61.2181, lon: -149.9003 },
  { name: 'Vancouver', lat: 49.2827, lon: -123.1207 },
  { name: 'Los Angeles', lat: 34.0522, lon: -118.2437 },
  { name: 'Chicago', lat: 41.8781, lon: -87.6298 },
  { name: 'New York', lat: 40.7128, lon: -74.006 },
  { name: 'Miami', lat: 25.7617, lon: -80.1918 },
  { name: 'Honolulu', lat: 21.3069, lon: -157.8583 },
  { name: 'Mexico City', lat: 19.4326, lon: -99.1332 },
  { name: 'Bogotá', lat: 4.711, lon: -74.0721 },
  { name: 'Lima', lat: -12.0464, lon: -77.0428 },
  { name: 'São Paulo', lat: -23.5505, lon: -46.6333 },
  { name: 'Santiago', lat: -33.4489, lon: -70.6693 },
  { name: 'Buenos Aires', lat: -34.6037, lon: -58.3816 },
];
