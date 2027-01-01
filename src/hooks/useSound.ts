import { useCallback, useEffect, useRef, useState } from 'react';
import { SoundEngine, loadSoundEnabled, saveSoundEnabled, type SoundCue } from '../audio/sound';

export interface SoundControls {
  enabled: boolean;
  /** Resume/create audio inside a user gesture before async work. */
  unlock: () => void;
  play: (cue: SoundCue) => void;
  toggle: () => void;
}

/**
 * Owns the single sound engine for the app and persists the on/off preference.
 * Sound is on by default; browsers still keep the AudioContext silent until the
 * first click or key press.
 */
export function useSound(): SoundControls {
  const [enabled, setEnabled] = useState(() => loadSoundEnabled());
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const engineRef = useRef<SoundEngine | null>(null);
  if (engineRef.current === null && typeof window !== 'undefined') {
    engineRef.current = new SoundEngine({ enabled });
  }

  useEffect(() => {
    engineRef.current?.setEnabled(enabled);
    saveSoundEnabled(enabled);
  }, [enabled]);

  const unlock = useCallback((): void => {
    engineRef.current?.unlock();
  }, []);

  const play = useCallback((cue: SoundCue): void => {
    engineRef.current?.play(cue);
  }, []);

  const toggle = useCallback((): void => {
    const next = !enabledRef.current;
    enabledRef.current = next;
    const engine = engineRef.current;
    engine?.setEnabled(next);
    setEnabled(next);
    if (next) engine?.play({ type: 'toggle' });
  }, []);

  return { enabled, unlock, play, toggle };
}
