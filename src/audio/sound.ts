import type { GradeTier } from '../game/grade';

export type SoundCue =
  | { type: 'start' }
  | { type: 'round'; score: number; noPin: boolean }
  | { type: 'summary'; completed: boolean; tier: GradeTier | null; roundsPlayed: number }
  | { type: 'tick'; seconds: number }
  | { type: 'toggle' };

export interface ToneSpec {
  /** Starting frequency in hertz. */
  freq: number;
  /** Delay from the start of the cue, in seconds. */
  at: number;
  duration: number;
  type?: OscillatorType;
  gain?: number;
  /** Optional glide target; exponential from `freq` to `slideTo`. */
  slideTo?: number;
}

const SOUND_KEY = 'isotherm.sound.v1';
const MASTER_GAIN = 0.6;

/** MIDI note number → frequency in hertz (A4 = 69 = 440 Hz). */
function note(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * The complete set of game cues as pure oscillator instructions. Web Audio
 * schedules these; keeping note choice here makes the sound design testable
 * without an audio device.
 */
export function buildCue(cue: SoundCue): ToneSpec[] {
  switch (cue.type) {
    case 'toggle':
      return [
        { freq: note(84), at: 0, duration: 0.08, type: 'triangle', gain: 0.055 },
        { freq: note(88), at: 0.06, duration: 0.12, type: 'triangle', gain: 0.06 },
      ];

    case 'start':
      return [
        { freq: note(72), at: 0, duration: 0.22, type: 'triangle', gain: 0.065 },
        { freq: note(76), at: 0.07, duration: 0.22, type: 'triangle', gain: 0.065 },
        { freq: note(79), at: 0.14, duration: 0.26, type: 'triangle', gain: 0.07 },
        { freq: note(84), at: 0.22, duration: 0.34, type: 'sine', gain: 0.035 },
      ];

    case 'round': {
      if (cue.noPin || cue.score <= 0) {
        // A soft, low "nothing pinned" bump rather than a harsh buzzer.
        return [
          { freq: note(57), at: 0, duration: 0.24, type: 'triangle', gain: 0.095, slideTo: note(50) },
        ];
      }
      if (cue.score >= 850) {
        return [
          { freq: note(84), at: 0, duration: 0.2, type: 'triangle', gain: 0.06 },
          { freq: note(88), at: 0.075, duration: 0.2, type: 'triangle', gain: 0.06 },
          { freq: note(91), at: 0.15, duration: 0.26, type: 'triangle', gain: 0.065 },
          { freq: note(96), at: 0.23, duration: 0.3, type: 'sine', gain: 0.03 },
        ];
      }
      if (cue.score >= 550) {
        return [
          { freq: note(79), at: 0, duration: 0.22, type: 'triangle', gain: 0.06 },
          { freq: note(84), at: 0.085, duration: 0.28, type: 'triangle', gain: 0.065 },
        ];
      }
      return [
        { freq: note(72), at: 0, duration: 0.22, type: 'sine', gain: 0.06 },
        { freq: note(76), at: 0.085, duration: 0.26, type: 'sine', gain: 0.06 },
      ];
    }

    case 'summary': {
      if (cue.roundsPlayed <= 0) return [];
      if (!cue.completed) {
        return [
          { freq: note(76), at: 0, duration: 0.22, type: 'sine', gain: 0.06 },
          { freq: note(72), at: 0.1, duration: 0.3, type: 'sine', gain: 0.06 },
        ];
      }
      if (cue.tier === 'S+' || cue.tier === 'S' || cue.tier === 'A') {
        return [
          { freq: note(72), at: 0, duration: 0.24, type: 'triangle', gain: 0.065 },
          { freq: note(76), at: 0.09, duration: 0.24, type: 'triangle', gain: 0.065 },
          { freq: note(79), at: 0.18, duration: 0.26, type: 'triangle', gain: 0.065 },
          { freq: note(84), at: 0.27, duration: 0.32, type: 'triangle', gain: 0.07 },
          { freq: note(84), at: 0.38, duration: 0.5, type: 'sine', gain: 0.04 },
          { freq: note(88), at: 0.38, duration: 0.5, type: 'sine', gain: 0.035 },
          { freq: note(91), at: 0.38, duration: 0.5, type: 'sine', gain: 0.035 },
        ];
      }
      if (cue.tier === 'B' || cue.tier === 'C') {
        return [
          { freq: note(72), at: 0, duration: 0.24, type: 'triangle', gain: 0.06 },
          { freq: note(76), at: 0.1, duration: 0.24, type: 'triangle', gain: 0.06 },
          { freq: note(79), at: 0.2, duration: 0.28, type: 'triangle', gain: 0.065 },
          { freq: note(84), at: 0.31, duration: 0.36, type: 'sine', gain: 0.035 },
        ];
      }
      return [
        { freq: note(72), at: 0, duration: 0.26, type: 'sine', gain: 0.06 },
        { freq: note(79), at: 0.12, duration: 0.36, type: 'sine', gain: 0.06 },
      ];
    }

    case 'tick': {
      const seconds = Math.max(1, Math.min(5, Math.round(cue.seconds)));
      const urgent = seconds <= 2;
      return [
        {
          freq: note(urgent ? 88 : 79),
          at: 0,
          duration: urgent ? 0.065 : 0.055,
          type: 'triangle',
          gain: urgent ? 0.08 : 0.055,
        },
      ];
    }
  }
}

export interface SoundEngineOptions {
  enabled?: boolean;
  /** Test seam for environments without Web Audio. */
  createContext?: () => AudioContext | null;
}

function defaultCreateContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const legacy = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const Ctor = window.AudioContext ?? legacy.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Tiny synthesized sound-effect player: no audio files to download and no
 * dependency. The AudioContext is created lazily on the first user gesture so
 * browser autoplay policies are respected, and every failure is swallowed —
 * sound must never break the game.
 */
export class SoundEngine {
  private enabled: boolean;
  private readonly createContext: () => AudioContext | null;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  constructor(options: SoundEngineOptions | boolean = {}) {
    if (typeof options === 'boolean') {
      this.enabled = options;
      this.createContext = defaultCreateContext;
    } else {
      this.enabled = options.enabled ?? true;
      this.createContext = options.createContext ?? defaultCreateContext;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.ctx && this.master) {
      try {
        const now = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setValueAtTime(enabled ? MASTER_GAIN : 0, now);
      } catch {
        // Ignore audio-clock errors.
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Create/resume the context inside a user gesture before any async work. */
  unlock(): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      try {
        void ctx.resume().catch(() => undefined);
      } catch {
        // Some browsers throw synchronously while locked down.
      }
    }
  }

  play(cue: SoundCue): void {
    if (!this.enabled) return;
    const tones = buildCue(cue);
    if (tones.length === 0) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      try {
        void ctx
          .resume()
          .then(() => this.schedule(ctx, tones))
          .catch(() => undefined);
      } catch {
        // Ignore.
      }
      return;
    }
    this.schedule(ctx, tones);
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    let ctx: AudioContext | null;
    try {
      ctx = this.createContext();
    } catch {
      return null;
    }
    if (!ctx) return null;
    try {
      const master = ctx.createGain();
      master.gain.value = this.enabled ? MASTER_GAIN : 0;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private schedule(ctx: AudioContext, tones: ToneSpec[]): void {
    const master = this.master;
    if (!master || !this.enabled) return;
    let base: number;
    try {
      base = ctx.currentTime + 0.01;
    } catch {
      return;
    }

    for (const tone of tones) {
      try {
        const oscillator = ctx.createOscillator();
        const envelope = ctx.createGain();
        oscillator.type = tone.type ?? 'sine';
        const startAt = base + tone.at;
        const endAt = startAt + tone.duration;
        oscillator.frequency.setValueAtTime(tone.freq, startAt);
        if (tone.slideTo !== undefined) {
          oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, tone.slideTo), endAt);
        }
        const peak = Math.max(0.0002, tone.gain ?? 0.065);
        envelope.gain.setValueAtTime(0.0001, startAt);
        envelope.gain.exponentialRampToValueAtTime(peak, startAt + Math.min(0.02, tone.duration / 3));
        envelope.gain.exponentialRampToValueAtTime(0.0001, endAt);
        oscillator.connect(envelope);
        envelope.connect(master);
        oscillator.start(startAt);
        oscillator.stop(endAt + 0.03);
      } catch {
        // One failed note should not stop the rest of the cue.
      }
    }
  }
}

export interface SoundStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): SoundStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadSoundEnabled(storage: SoundStorage | null = browserStorage()): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveSoundEnabled(
  enabled: boolean,
  storage: SoundStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SOUND_KEY, enabled ? 'on' : 'off');
  } catch {
    // Private mode or a full store: the in-memory preference still works.
  }
}

export { SOUND_KEY };
