import { useEffect, useState } from 'react';
import { PresenceClient, type PresenceState } from '../net/presence';

const OFFLINE: PresenceState = { connected: false, count: 0 };

/**
 * Keeps a lightweight presence heartbeat while the app is open and returns
 * the number of live players (including this tab once connected).
 */
export function usePresence(): PresenceState {
  const [state, setState] = useState<PresenceState>(OFFLINE);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return undefined;
    }

    const client = new PresenceClient({ onUpdate: setState });
    client.start();

    const handleVisibility = (): void => {
      if (!document.hidden) client.wake();
    };
    const handleOnline = (): void => {
      client.wake();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      client.stop();
    };
  }, []);

  return state;
}
