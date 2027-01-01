import { useCallback, useEffect, useRef, useState } from 'react';
import { periodKeysAt } from '../leaderboard/periods';
import type { LeaderboardState, PeriodKind } from '../leaderboard/types';
import { LeaderboardClient, type SubmitRunInput } from '../net/leaderboard';

export interface UseLeaderboardResult extends LeaderboardState {
  /** Record a completed five-round run; returns the periods it improved. */
  submitRun: (input: SubmitRunInput) => PeriodKind[];
  /** Skip the reconnect backoff after a visible failure. */
  retry: () => void;
  /** Ask connected peers to re-announce their bests (rate-limited). */
  refresh: () => void;
}

function unavailableState(): LeaderboardState {
  return {
    status: 'offline',
    keys: periodKeysAt(Date.now()),
    today: {},
    week: {},
    allTime: {},
    usingCache: false,
  };
}

/**
 * Keeps one leaderboard MQTT connection per tab alive across the landing,
 * HUD and summary screens, and mirrors its state into React.
 */
export function useLeaderboard(): UseLeaderboardResult {
  const clientRef = useRef<LeaderboardClient | null>(null);
  if (
    clientRef.current === null &&
    typeof window !== 'undefined' &&
    typeof WebSocket !== 'undefined'
  ) {
    clientRef.current = new LeaderboardClient();
  }

  const [state, setState] = useState<LeaderboardState>(
    () => clientRef.current?.getState() ?? unavailableState(),
  );

  useEffect(() => {
    const client = clientRef.current;
    if (!client) return undefined;

    client.setOnUpdate(setState);
    setState(client.getState());
    client.start();

    const handleVisibility = (): void => {
      if (document.hidden) client.flush();
      else client.wake();
    };
    const handleOnline = (): void => {
      client.wake();
    };
    const handlePageHide = (): void => {
      client.flush();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
      client.setOnUpdate(undefined);
      client.stop();
    };
  }, []);

  const submitRun = useCallback((input: SubmitRunInput): PeriodKind[] => {
    return clientRef.current?.submitRun(input) ?? [];
  }, []);

  const retry = useCallback((): void => {
    clientRef.current?.retry();
  }, []);

  const refresh = useCallback((): void => {
    clientRef.current?.refresh();
  }, []);

  return { ...state, submitRun, retry, refresh };
}
