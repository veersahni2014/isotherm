import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { GeoPoint, GuessResult, WeatherSnapshot } from '../game/types';
import { MapScene } from '../map/MapScene';
import type { PixelRect } from '../map/view';

export interface MapHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  /** Laid-out rect of the result sheet in viewport pixels, or null when it is gone. */
  setResultSheet: (rect: PixelRect | null) => void;
}

interface MapCanvasProps {
  snapshot: WeatherSnapshot | null;
  pin: GeoPoint | null;
  /** Set only while a round result is being revealed. */
  reveal: GuessResult | null;
  /** True while the player may place or drag a pin. */
  interactive: boolean;
  onPick: (point: GeoPoint) => void;
  onReady: () => void;
  onError: (message: string) => void;
}

/**
 * React wrapper around the imperative MapScene. The Three.js canvas and map
 * overlays live entirely inside MapScene; React only sends it state and
 * receives pin placements.
 */
export const MapCanvas = memo(
  forwardRef<MapHandle, MapCanvasProps>(function MapCanvas(
    { snapshot, pin, reveal, interactive, onPick, onReady, onError },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const sceneRef = useRef<MapScene | null>(null);
    const [scene, setScene] = useState<MapScene | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const pickRef = useRef(onPick);
    const readyRef = useRef(onReady);
    const errorRef = useRef(onError);
    pickRef.current = onPick;
    readyRef.current = onReady;
    errorRef.current = onError;

    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => sceneRef.current?.zoomBy(0.78),
        zoomOut: () => sceneRef.current?.zoomBy(1.28),
        resetView: () => sceneRef.current?.resetView(),
        setResultSheet: (rect) => sceneRef.current?.setRevealSheet(rect),
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return undefined;

      let cancelled = false;
      let instance: MapScene | null = null;

      MapScene.create(container, {
        onPick: (point) => pickRef.current(point),
      })
        .then((created) => {
          if (cancelled) {
            created.dispose();
            return;
          }
          instance = created;
          sceneRef.current = created;
          setScene(created);
          readyRef.current();
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message =
            error instanceof Error ? error.message : 'The interactive map could not be initialised.';
          setErrorMessage(message);
          errorRef.current(message);
        });

      return () => {
        cancelled = true;
        if (instance) {
          instance.dispose();
          instance = null;
        }
        sceneRef.current = null;
      };
    }, []);

    useEffect(() => {
      scene?.setSnapshot(snapshot);
    }, [scene, snapshot]);

    useEffect(() => {
      scene?.setPin(pin);
    }, [scene, pin]);

    useEffect(() => {
      scene?.setPickEnabled(interactive);
    }, [scene, interactive]);

    useEffect(() => {
      if (!scene) return;
      if (interactive || !reveal) {
        scene.clearReveal();
        return;
      }
      scene.showReveal({
        target: reveal.target,
        guess: reveal.guess,
        nearestMatch: reveal.nearestMatch,
        pinReading: reveal.pinReading,
      });
    }, [scene, interactive, reveal]);

    return (
      <div className="map-root" ref={containerRef}>
        {errorMessage ? (
          <div className="map-fallback" role="alert">
            <strong>This map needs WebGL 2.</strong>
            <p>{errorMessage} Try updating your browser or enabling hardware acceleration.</p>
          </div>
        ) : null}
      </div>
    );
  }),
);
