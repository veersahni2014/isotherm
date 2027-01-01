import { describe, expect, it } from 'vitest';
import {
  SOUND_KEY,
  SoundEngine,
  buildCue,
  loadSoundEnabled,
  saveSoundEnabled,
  type SoundStorage,
} from '../src/audio/sound';

function memoryStorage(): SoundStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

interface FakeAudio {
  context: AudioContext;
  stats: {
    created: number;
    oscillators: number;
    started: number;
    stopped: number;
    resumed: number;
    masterGainValues: number[];
  };
  setState: (state: AudioContextState) => void;
}

function fakeAudio(initialState: AudioContextState = 'running'): FakeAudio {
  const stats = {
    created: 0,
    oscillators: 0,
    started: 0,
    stopped: 0,
    resumed: 0,
    masterGainValues: [] as number[],
  };
  const audioParam = (onSet?: (value: number) => void) => ({
    value: 0,
    setValueAtTime: (value: number) => onSet?.(value),
    exponentialRampToValueAtTime: (_value: number) => undefined,
    cancelScheduledValues: () => undefined,
  });
  const context = {
    state: initialState,
    currentTime: 1.5,
    destination: {},
    createGain: () => {
      const param = audioParam((value) => stats.masterGainValues.push(value));
      return { gain: param, connect: () => undefined };
    },
    createOscillator: () => {
      stats.oscillators += 1;
      return {
        type: 'sine',
        frequency: audioParam(),
        connect: () => undefined,
        start: () => {
          stats.started += 1;
        },
        stop: () => {
          stats.stopped += 1;
        },
      };
    },
    resume: async () => {
      stats.resumed += 1;
      context.state = 'running';
    },
  };
  return {
    context: context as unknown as AudioContext,
    stats,
    setState: (state) => {
      context.state = state;
    },
  };
}

describe('sound cues', () => {
  it('gives start and toggle short, valid rising cues', () => {
    const start = buildCue({ type: 'start' });
    expect(start.length).toBeGreaterThanOrEqual(3);
    expect(start[start.length - 1].freq).toBeGreaterThan(start[0].freq);
    for (const tone of start) {
      expect(tone.freq).toBeGreaterThan(0);
      expect(tone.at).toBeGreaterThanOrEqual(0);
      expect(tone.duration).toBeGreaterThan(0);
      expect(tone.gain ?? 0).toBeGreaterThan(0);
    }

    const toggle = buildCue({ type: 'toggle' });
    expect(toggle).toHaveLength(2);
    expect(toggle[1].freq).toBeGreaterThan(toggle[0].freq);
  });

  it('rewards better rounds with brighter, longer cues', () => {
    const noPin = buildCue({ type: 'round', score: 0, noPin: true });
    const zero = buildCue({ type: 'round', score: 0, noPin: false });
    const low = buildCue({ type: 'round', score: 200, noPin: false });
    const mid = buildCue({ type: 'round', score: 700, noPin: false });
    const high = buildCue({ type: 'round', score: 960, noPin: false });
    const top = buildCue({ type: 'round', score: 1000, noPin: false });

    // No pin stays a soft low bump; a pinned low score is two gentle notes.
    expect(noPin).toHaveLength(1);
    expect(noPin[0].slideTo).toBeLessThan(noPin[0].freq);
    expect(zero).toEqual(noPin);
    expect(low).toHaveLength(2);
    expect(mid).toHaveLength(2);
    expect(mid[0].freq).toBeGreaterThan(low[0].freq);
    expect(high.length).toBeGreaterThan(mid.length);
    expect(Math.max(...high.map((tone) => tone.freq))).toBeGreaterThan(
      Math.max(...mid.map((tone) => tone.freq)),
    );
    // A perfect pinned round gets the same celebratory cue as a 960.
    expect(top).toEqual(high);
  });

  it('tailors the summary fanfare to completion and grade', () => {
    expect(buildCue({ type: 'summary', completed: false, tier: null, roundsPlayed: 0 })).toEqual([]);
    const incomplete = buildCue({ type: 'summary', completed: false, tier: 'A', roundsPlayed: 3 });
    expect(incomplete[0].freq).toBeGreaterThan(incomplete[1].freq);

    const top = buildCue({ type: 'summary', completed: true, tier: 'S+', roundsPlayed: 5 });
    const middle = buildCue({ type: 'summary', completed: true, tier: 'B', roundsPlayed: 5 });
    const low = buildCue({ type: 'summary', completed: true, tier: 'E', roundsPlayed: 5 });
    expect(top.length).toBeGreaterThan(middle.length);
    expect(middle.length).toBeGreaterThan(low.length);
    expect(Math.max(...top.map((tone) => tone.freq))).toBeGreaterThan(
      Math.max(...low.map((tone) => tone.freq)),
    );
    expect(buildCue({ type: 'summary', completed: true, tier: 'S', roundsPlayed: 5 })).toEqual(top);
  });

  it('makes the last two countdown ticks higher and louder than the first three', () => {
    const five = buildCue({ type: 'tick', seconds: 5 });
    const four = buildCue({ type: 'tick', seconds: 4 });
    const two = buildCue({ type: 'tick', seconds: 2 });
    const one = buildCue({ type: 'tick', seconds: 1 });
    expect(five).toEqual(four);
    expect(two[0].freq).toBeGreaterThan(five[0].freq);
    expect(two[0].gain!).toBeGreaterThan(five[0].gain!);
    expect(one[0].freq).toBeGreaterThanOrEqual(two[0].freq);
    expect(buildCue({ type: 'tick', seconds: 99 })).toEqual(five);
  });
});

describe('sound preference', () => {
  it('defaults to on, persists off/on and tolerates unavailable storage', () => {
    const storage = memoryStorage();
    expect(loadSoundEnabled(storage)).toBe(true);
    saveSoundEnabled(false, storage);
    expect(storage.values.get(SOUND_KEY)).toBe('off');
    expect(loadSoundEnabled(storage)).toBe(false);
    saveSoundEnabled(true, storage);
    expect(storage.values.get(SOUND_KEY)).toBe('on');
    expect(loadSoundEnabled(storage)).toBe(true);

    const broken: SoundStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadSoundEnabled(broken)).toBe(true);
    expect(() => saveSoundEnabled(false, broken)).not.toThrow();
    expect(loadSoundEnabled(null)).toBe(true);
  });
});

describe('SoundEngine', () => {
  it('does nothing while muted, including not creating an AudioContext', () => {
    const audio = fakeAudio();
    let created = 0;
    const engine = new SoundEngine({
      enabled: false,
      createContext: () => {
        created += 1;
        return audio.context;
      },
    });
    engine.unlock();
    engine.play({ type: 'start' });
    expect(created).toBe(0);
    expect(audio.stats.oscillators).toBe(0);
  });

  it('reuses one context and schedules each cue when enabled', () => {
    const audio = fakeAudio();
    let created = 0;
    const engine = new SoundEngine({
      enabled: true,
      createContext: () => {
        created += 1;
        return audio.context;
      },
    });

    engine.play({ type: 'start' });
    expect(created).toBe(1);
    expect(audio.stats.oscillators).toBe(buildCue({ type: 'start' }).length);
    expect(audio.stats.started).toBe(audio.stats.oscillators);
    expect(audio.stats.stopped).toBe(audio.stats.oscillators);

    engine.play({ type: 'tick', seconds: 3 });
    expect(created).toBe(1);
    expect(audio.stats.oscillators).toBe(buildCue({ type: 'start' }).length + 1);

    // Muting immediately gates further notes without throwing away the context.
    engine.setEnabled(false);
    expect(audio.stats.masterGainValues.at(-1)).toBe(0);
    const before = audio.stats.oscillators;
    engine.play({ type: 'toggle' });
    expect(audio.stats.oscillators).toBe(before);
  });

  it('resumes a suspended context before scheduling notes', async () => {
    const audio = fakeAudio('suspended');
    const engine = new SoundEngine({
      enabled: true,
      createContext: () => audio.context,
    });
    engine.play({ type: 'toggle' });
    expect(audio.stats.resumed).toBe(1);
    expect(audio.stats.oscillators).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(audio.stats.oscillators).toBe(2);
  });

  it('swallows context and node failures so sound never breaks play', () => {
    const engine = new SoundEngine({
      enabled: true,
      createContext: () => null,
    });
    expect(() => engine.play({ type: 'start' })).not.toThrow();
    expect(() => engine.unlock()).not.toThrow();

    const throwing = new SoundEngine({
      enabled: true,
      createContext: () => {
        throw new Error('no audio device');
      },
    });
    expect(() => throwing.play({ type: 'start' })).not.toThrow();
  });
});
