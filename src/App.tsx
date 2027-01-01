import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GeoPoint, GuessResult, RunState, Stats, WeatherSnapshot } from './game/types';
import { scoreGuess } from './game/scoring';
import { gradeOrdinal, gradeRun } from './game/grade';
import { pickTarget } from './game/target';
import { isFreshSnapshot, formatSnapshotTime, clampPinLat } from './weather/grid';
import { FALLBACK_SNAPSHOT } from './weather/fallbackSnapshot';
import { RateLimitError, buildBatches, fetchWeatherSnapshot } from './weather/openMeteo';
import {
  loadCachedSnapshot,
  loadPlayerName,
  loadStats,
  savePlayerName,
  saveSnapshot,
  saveStats,
} from './game/storage';
import { normalizePlayerName } from './game/player';
import { MAX_ROUNDS } from './game/run';
import { usePresence } from './hooks/usePresence';
import { useLeaderboard } from './hooks/useLeaderboard';
import { useSound } from './hooks/useSound';
import { nameKeyFor } from './leaderboard/protocol';
import { findRanked, gapToNext, rankEntries } from './leaderboard/ranking';
import type { PeriodKind } from './leaderboard/types';
import { MapCanvas, type MapHandle } from './components/MapCanvas';
import { Landing, type WeatherUiState } from './components/Landing';
import { ActionBar, ObjectiveCard, TopBar, ZoomControls } from './components/Hud';
import { LeaderboardOverlay } from './components/LeaderboardOverlay';
import { ResultSheet } from './components/ResultSheet';
import { SummaryModal, type SummaryLeaderboard } from './components/SummaryModal';
import type { PixelRect } from './map/view';

type Phase = 'menu' | 'guessing' | 'revealing' | 'summary';

interface SubmittedRun {
  name: string;
  improved: PeriodKind[];
}

const ROUND_MS = 45_000;
const TOTAL_BATCHES = buildBatches().length;

export default function App() {
  const [phase, setPhase] = useState<Phase>('menu');
  const phaseRef = useRef<Phase>('menu');

  const [snapshot, setSnapshot] = useState<WeatherSnapshot | null>(null);
  const snapshotRef = useRef<WeatherSnapshot | null>(null);

  const [weather, setWeather] = useState<WeatherUiState>({
    status: 'loading',
    progress: 0,
    completed: 0,
    total: TOTAL_BATCHES,
    error: null,
    usingStale: false,
  });
  const fetchPromiseRef = useRef<Promise<WeatherSnapshot | null> | null>(null);

  const [run, setRun] = useState<RunState | null>(null);
  const runRef = useRef<RunState | null>(null);

  const [pin, setPin] = useState<GeoPoint | null>(null);
  const pinRef = useRef<GeoPoint | null>(null);

  const [result, setResult] = useState<GuessResult | null>(null);
  const resultRef = useRef<GuessResult | null>(null);

  const [remainingMs, setRemainingMs] = useState(ROUND_MS);
  const remainingRef = useRef(ROUND_MS);
  const lastTickSecondRef = useRef(0);
  const lockedRef = useRef(false);

  const [stats, setStats] = useState<Stats>(() => loadStats());
  const statsRef = useRef(stats);
  statsRef.current = stats;

  const [playerName, setPlayerName] = useState(() => loadPlayerName());
  const presence = usePresence();
  const onlineCount = presence.connected ? presence.count : null;
  const {
    submitRun: submitLeaderboardRun,
    retry: retryLeaderboard,
    refresh: refreshLeaderboard,
    ...leaderboardState
  } = useLeaderboard();
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [lastSubmission, setLastSubmission] = useState<SubmittedRun | null>(null);
  const {
    enabled: soundEnabled,
    unlock: unlockSound,
    play: playSound,
    toggle: toggleSound,
  } = useSound();

  const openLeaderboard = useCallback(() => {
    refreshLeaderboard();
    setLeaderboardOpen(true);
  }, [refreshLeaderboard]);
  const closeLeaderboard = useCallback(() => setLeaderboardOpen(false), []);

  const playerKey = nameKeyFor(playerName);
  const todayRanked = useMemo(() => rankEntries(leaderboardState.today), [leaderboardState.today]);
  const allTimeRanked = useMemo(
    () => rankEntries(leaderboardState.allTime),
    [leaderboardState.allTime],
  );
  const hudRank =
    leaderboardState.status === 'live' && playerKey
      ? (findRanked(todayRanked, playerKey)?.rank ?? null)
      : undefined;

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const startingRef = useRef(false);

  const mapRef = useRef<MapHandle>(null);

  // ---------------------------------------------------------------------------
  // Result sheet measurement: the map camera frames the reveal clear of it
  // ---------------------------------------------------------------------------

  const sheetElementRef = useRef<HTMLElement | null>(null);
  const sheetObserverRef = useRef<ResizeObserver | null>(null);

  const measureSheet = useCallback(() => {
    const element = sheetElementRef.current;
    if (!element) return;
    // offset* gives the laid-out box, unaffected by the slide-in transform.
    const rect: PixelRect = {
      left: element.offsetLeft,
      top: element.offsetTop,
      right: element.offsetLeft + element.offsetWidth,
      bottom: element.offsetTop + element.offsetHeight,
    };
    mapRef.current?.setResultSheet(rect);
  }, []);

  const attachSheet = useCallback(
    (element: HTMLElement | null) => {
      sheetObserverRef.current?.disconnect();
      sheetObserverRef.current = null;
      sheetElementRef.current = element;
      if (!element) {
        mapRef.current?.setResultSheet(null);
        return;
      }
      measureSheet();
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => measureSheet());
        observer.observe(element);
        sheetObserverRef.current = observer;
      }
    },
    [measureSheet],
  );

  useEffect(() => {
    window.addEventListener('resize', measureSheet);
    return () => {
      window.removeEventListener('resize', measureSheet);
      sheetObserverRef.current?.disconnect();
      sheetObserverRef.current = null;
    };
  }, [measureSheet]);

  // ---------------------------------------------------------------------------
  // Weather snapshot loading
  // ---------------------------------------------------------------------------

  const refreshWeather = useCallback(async (): Promise<WeatherSnapshot | null> => {
    if (fetchPromiseRef.current) return fetchPromiseRef.current;

    const hadSnapshot = snapshotRef.current !== null;
    const total = buildBatches().length;
    const promise = (async (): Promise<WeatherSnapshot | null> => {
      setWeather((prev) => ({
        status: hadSnapshot ? 'refreshing' : 'loading',
        progress: 0,
        completed: 0,
        total,
        error: null,
        usingStale: prev.usingStale,
      }));

      try {
        const fresh = await fetchWeatherSnapshot({
          onProgress: (completed, batches) => {
            setWeather((prev) => ({
              ...prev,
              completed,
              total: batches,
              progress: batches > 0 ? completed / batches : 0,
            }));
          },
        });
        snapshotRef.current = fresh;
        setSnapshot(fresh);
        saveSnapshot(fresh);
        setWeather({
          status: 'ready',
          progress: 1,
          completed: total,
          total,
          error: null,
          usingStale: false,
        });
        return fresh;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'The live weather service could not be reached.';
        // Prefer this device's last successful snapshot. If the quota blocked a
        // first-time visitor (nothing cached yet), still let them play on the
        // bundled snapshot of real last-recorded readings.
        const recordedFallback =
          snapshotRef.current ?? (error instanceof RateLimitError ? FALLBACK_SNAPSHOT : null);
        if (recordedFallback) {
          if (snapshotRef.current === null) {
            snapshotRef.current = recordedFallback;
            setSnapshot(recordedFallback);
          }
          setWeather({
            status: 'ready',
            progress: 1,
            completed: total,
            total,
            error: `Live weather could not be refreshed (${message})`,
            usingStale: true,
          });
          return recordedFallback;
        }
        setWeather({
          status: 'error',
          progress: 0,
          completed: 0,
          total,
          error: message,
          usingStale: false,
        });
        return null;
      } finally {
        fetchPromiseRef.current = null;
      }
    })();

    fetchPromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    const cached = loadCachedSnapshot();
    if (cached) {
      snapshotRef.current = cached;
      setSnapshot(cached);
      if (isFreshSnapshot(cached)) {
        setWeather({
          status: 'ready',
          progress: 1,
          completed: TOTAL_BATCHES,
          total: TOTAL_BATCHES,
          error: null,
          usingStale: false,
        });
        return;
      }
    }
    void refreshWeather();
  }, [refreshWeather]);

  // ---------------------------------------------------------------------------
  // Run control
  // ---------------------------------------------------------------------------

  const beginRun = useCallback((snap: WeatherSnapshot, name: string) => {
    const target = pickTarget(snap, []);
    const nextRun: RunState = {
      snapshot: snap,
      playerName: name,
      round: 1,
      target,
      baseTotal: 0,
      roundsPlayed: 0,
      bestRound: 0,
      recentTargets: [target],
      startBestScore: statsRef.current.bestScore,
    };
    runRef.current = nextRun;
    setRun(nextRun);
    setLastSubmission(null);
    pinRef.current = null;
    setPin(null);
    resultRef.current = null;
    setResult(null);
    remainingRef.current = ROUND_MS;
    setRemainingMs(ROUND_MS);
    lastTickSecondRef.current = 0;
    lockedRef.current = false;
    phaseRef.current = 'guessing';
    setPhase('guessing');
    playSound({ type: 'start' });
  }, [playSound]);

  const handleStart = useCallback(async () => {
    if (startingRef.current) return;
    // Unlock audio synchronously inside the click/submit gesture; the weather
    // refresh below may be asynchronous.
    unlockSound();
    const name = normalizePlayerName(playerName);
    if (!name) return;
    startingRef.current = true;
    setIsStarting(true);
    try {
      let snap = snapshotRef.current;
      if (!snap || !isFreshSnapshot(snap)) {
        snap = await refreshWeather();
      }
      if (!snap) return;
      if (name !== playerName) setPlayerName(name);
      savePlayerName(name);
      beginRun(snap, name);
      // Every fresh run starts from the full-world view, wherever the last one ended.
      mapRef.current?.resetView();
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  }, [beginRun, playerName, refreshWeather, unlockSound]);

  const handlePick = useCallback((point: GeoPoint) => {
    if (phaseRef.current !== 'guessing') return;
    const next = { lat: clampPinLat(point.lat), lon: Math.max(-180, Math.min(180, point.lon)) };
    pinRef.current = next;
    setPin(next);
  }, []);

  const lockIn = useCallback(() => {
    if (phaseRef.current !== 'guessing' || lockedRef.current) return;
    const currentRun = runRef.current;
    if (!currentRun) return;
    lockedRef.current = true;

    const guess = pinRef.current;
    const roundResult = scoreGuess(currentRun.snapshot, currentRun.target, guess);
    resultRef.current = roundResult;
    setResult(roundResult);
    playSound({ type: 'round', score: roundResult.total, noPin: roundResult.noPin });

    // Rounds bank plain base points; the run grade's multiplier is settled once at the end.
    const nextRun: RunState = {
      ...currentRun,
      baseTotal: currentRun.baseTotal + roundResult.total,
      roundsPlayed: currentRun.roundsPlayed + 1,
      bestRound: Math.max(currentRun.bestRound, roundResult.total),
    };
    runRef.current = nextRun;
    setRun(nextRun);

    if (roundResult.total > statsRef.current.bestRound) {
      const nextStats: Stats = { ...statsRef.current, bestRound: roundResult.total };
      statsRef.current = nextStats;
      setStats(nextStats);
      saveStats(nextStats);
    }

    phaseRef.current = 'revealing';
    setPhase('revealing');
  }, [playSound]);

  const endRun = useCallback(() => {
    const currentPhase = phaseRef.current;
    if (currentPhase !== 'guessing' && currentPhase !== 'revealing') return;
    const currentRun = runRef.current;
    let submitted: SubmittedRun | null = null;
    if (currentRun) {
      const previousStats = statsRef.current;
      const settlement = gradeRun(currentRun.baseTotal, currentRun.roundsPlayed);
      // Only completed five-round runs earn a letter grade; the multiplier
      // (including the sub-1× penalty) still applies to every run.
      const bestGrade =
        settlement.completed &&
        settlement.tier !== null &&
        (previousStats.bestGrade === null ||
          gradeOrdinal(settlement.tier) > gradeOrdinal(previousStats.bestGrade))
          ? settlement.tier
          : previousStats.bestGrade;
      const nextStats: Stats = {
        ...previousStats,
        bestScore: Math.max(previousStats.bestScore, settlement.finalTotal),
        bestGrade,
        runsPlayed: previousStats.runsPlayed + 1,
      };
      statsRef.current = nextStats;
      setStats(nextStats);
      saveStats(nextStats);

      // Only full five-round runs with a positive settled score enter the
      // leaderboard. Offline the client keeps the entry and publishes on reconnect.
      if (settlement.roundsPlayed === MAX_ROUNDS && settlement.finalTotal > 0) {
        const improved = submitLeaderboardRun({
          name: currentRun.playerName,
          roundsPlayed: settlement.roundsPlayed,
          finalTotal: settlement.finalTotal,
        });
        submitted = { name: currentRun.playerName, improved };
      }
      playSound({
        type: 'summary',
        completed: settlement.completed,
        tier: settlement.tier,
        roundsPlayed: settlement.roundsPlayed,
      });
    }
    setLastSubmission(submitted);
    phaseRef.current = 'summary';
    setPhase('summary');
  }, [playSound, submitLeaderboardRun]);

  const nextRound = useCallback(() => {
    if (phaseRef.current !== 'revealing') return;
    const currentRun = runRef.current;
    if (!currentRun) return;

    // The fifth result ends the run; "See summary" opens the run summary.
    if (currentRun.round >= MAX_ROUNDS) {
      endRun();
      return;
    }

    let target: number;
    try {
      target = pickTarget(currentRun.snapshot, currentRun.recentTargets);
    } catch {
      target = currentRun.target;
    }
    const nextRun: RunState = {
      ...currentRun,
      round: currentRun.round + 1,
      target,
      recentTargets: [...currentRun.recentTargets, target].slice(-3),
    };
    runRef.current = nextRun;
    setRun(nextRun);
    pinRef.current = null;
    setPin(null);
    resultRef.current = null;
    setResult(null);
    remainingRef.current = ROUND_MS;
    setRemainingMs(ROUND_MS);
    lastTickSecondRef.current = 0;
    lockedRef.current = false;
    phaseRef.current = 'guessing';
    setPhase('guessing');
    // Every round starts from the default world view, not the previous reveal framing.
    mapRef.current?.resetView();
  }, [endRun]);

  const backToMenu = useCallback(() => {
    if (startingRef.current) return;
    phaseRef.current = 'menu';
    setPhase('menu');
    runRef.current = null;
    setRun(null);
    setLastSubmission(null);
    resultRef.current = null;
    setResult(null);
    pinRef.current = null;
    setPin(null);
    remainingRef.current = ROUND_MS;
    setRemainingMs(ROUND_MS);
    lastTickSecondRef.current = 0;
    lockedRef.current = false;
  }, []);

  const handleRetry = useCallback(() => {
    void refreshWeather();
  }, [refreshWeather]);

  const handleMapReady = useCallback(() => {
    setMapReady(true);
    setMapError(null);
  }, []);

  const handleMapError = useCallback((message: string) => {
    setMapReady(false);
    setMapError(message);
  }, []);

  // ---------------------------------------------------------------------------
  // Round timer: 45 seconds of active guessing, paused while the tab is hidden
  // or the full leaderboard overlay is open
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (phase !== 'guessing') return undefined;

    let deadline = performance.now() + Math.max(0, remainingRef.current);
    let tabPaused = document.hidden;
    let paused = tabPaused || leaderboardOpen;

    const handleVisibility = (): void => {
      tabPaused = document.hidden;
      const nextPaused = tabPaused || leaderboardOpen;
      if (nextPaused === paused) return;
      if (nextPaused) {
        remainingRef.current = Math.max(0, deadline - performance.now());
        paused = true;
      } else {
        deadline = performance.now() + remainingRef.current;
        paused = false;
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(() => {
      if (paused) return;
      const remaining = Math.max(0, deadline - performance.now());
      remainingRef.current = remaining;
      setRemainingMs(remaining);
      const second = Math.ceil(remaining / 1000);
      if (remaining > 0 && second <= 5 && second !== lastTickSecondRef.current) {
        lastTickSecondRef.current = second;
        playSound({ type: 'tick', seconds: second });
      }
      if (remaining <= 0) {
        window.clearInterval(interval);
        lockIn();
      }
    }, 100);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [phase, run?.round, lockIn, leaderboardOpen, playSound]);

  // Keyboard shortcuts: Enter locks in / advances when focus isn't on a control.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (leaderboardOpen) return;
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key !== 'Enter') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea, [role="button"]')) return;

      if (phaseRef.current === 'guessing' && pinRef.current) {
        event.preventDefault();
        lockIn();
      } else if (phaseRef.current === 'revealing') {
        event.preventDefault();
        nextRound();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lockIn, nextRound, leaderboardOpen]);

  // Sound toggle shortcut: M works on every screen except while typing.
  useEffect(() => {
    const handleSoundKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key.toLowerCase() !== 'm') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      toggleSound();
    };
    window.addEventListener('keydown', handleSoundKey);
    return () => window.removeEventListener('keydown', handleSoundKey);
  }, [toggleSound]);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const showHud = (phase === 'guessing' || phase === 'revealing') && run !== null;
  const showResult = phase === 'revealing' && result !== null && run !== null;
  const lastUpdatedLabel = snapshot ? formatSnapshotTime(snapshot.fetchedAt) : null;
  // The running pace is the grade of the average so far and its multiplier,
  // shown in the HUD as "A ×1.5" — it only settles when the run ends.
  const settlement = run ? gradeRun(run.baseTotal, run.roundsPlayed) : null;
  const pace =
    settlement && settlement.roundsPlayed > 0 && settlement.tier !== null
      ? { tier: settlement.tier, multiplier: settlement.multiplier }
      : null;

  let summaryLeaderboard: SummaryLeaderboard | null = null;
  if (run && settlement) {
    const summaryKey = nameKeyFor(run.playerName);
    const mineToday = findRanked(todayRanked, summaryKey);
    const mineAllTime = findRanked(allTimeRanked, summaryKey);
    summaryLeaderboard = {
      status: leaderboardState.status,
      eligible: settlement.roundsPlayed === MAX_ROUNDS && settlement.finalTotal > 0,
      roundsPlayed: settlement.roundsPlayed,
      todayRank: mineToday?.rank ?? null,
      gap: gapToNext(todayRanked, summaryKey),
      allTimeRank: mineAllTime?.rank ?? null,
      improvedToday:
        lastSubmission !== null &&
        lastSubmission.name === run.playerName &&
        lastSubmission.improved.includes('today'),
    };
  }

  return (
    <div className={`app app--${phase}`}>
      <MapCanvas
        ref={mapRef}
        snapshot={snapshot}
        pin={pin}
        reveal={phase === 'revealing' ? result : null}
        interactive={phase === 'guessing'}
        onPick={handlePick}
        onReady={handleMapReady}
        onError={handleMapError}
      />

      <div className="app__vignette" aria-hidden="true" />

      {showHud && run ? (
        <>
          <div className="hud">
            <TopBar
              round={run.round}
              totalRounds={MAX_ROUNDS}
              baseTotal={run.baseTotal}
              pace={pace}
              onlineCount={onlineCount}
              leaderboardRank={hudRank}
              onOpenLeaderboard={openLeaderboard}
              onEndRun={endRun}
            />
            {phase === 'guessing' ? (
              <ObjectiveCard target={run.target} remainingMs={remainingMs} totalMs={ROUND_MS} />
            ) : null}
          </div>

          {phase === 'guessing' ? (
            <>
              <ZoomControls
                onZoomIn={() => mapRef.current?.zoomIn()}
                onZoomOut={() => mapRef.current?.zoomOut()}
                onReset={() => mapRef.current?.resetView()}
              />
              <ActionBar hasPin={pin !== null} onLockIn={lockIn} />
            </>
          ) : null}

          <p className="map-credit" aria-hidden="true">
            Weather by Open-Meteo · Map by Natural Earth
          </p>
        </>
      ) : null}

      {showResult && result && run ? (
        <ResultSheet
          key={run.round}
          ref={attachSheet}
          result={result}
          round={run.round}
          totalRounds={MAX_ROUNDS}
          onNext={nextRound}
        />
      ) : null}

      {phase === 'menu' ? (
        <Landing
          weather={weather}
          mapReady={mapReady}
          mapError={mapError}
          stats={stats}
          playerName={playerName}
          onlineCount={onlineCount}
          leaderboard={leaderboardState}
          isStarting={isStarting}
          lastUpdatedLabel={lastUpdatedLabel}
          onPlayerNameChange={setPlayerName}
          onStart={() => {
            void handleStart();
          }}
          onRetry={handleRetry}
          onOpenLeaderboard={openLeaderboard}
          soundEnabled={soundEnabled}
          onToggleSound={toggleSound}
        />
      ) : null}

      {phase === 'summary' && run && settlement && summaryLeaderboard ? (
        <SummaryModal
          playerName={run.playerName}
          summary={{
            ...settlement,
            bestRound: run.bestRound,
            startBestScore: run.startBestScore,
          }}
          stats={stats}
          leaderboard={summaryLeaderboard}
          isStarting={isStarting}
          onPlayAgain={() => {
            void handleStart();
          }}
          onMenu={backToMenu}
          onOpenLeaderboard={openLeaderboard}
        />
      ) : null}

      {leaderboardOpen ? (
        <LeaderboardOverlay
          leaderboard={leaderboardState}
          playerName={playerName}
          onClose={closeLeaderboard}
          onRetry={retryLeaderboard}
          soundEnabled={soundEnabled}
          onToggleSound={toggleSound}
        />
      ) : null}
    </div>
  );
}
