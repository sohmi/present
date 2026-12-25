import { useCallback, useEffect, useRef, useState } from 'react';

import type { PublicSessionState } from './api';
import { isLivePollReveal } from './pollReveal';
import type { SnapshotDelivery } from './ws';

export interface PollRevealSignal {
  sessionId: string;
  blockId: string;
  token: number;
}

/**
 * Detects a poll becoming revealed from a live WebSocket push while the screen
 * stays open. The first snapshot of each socket connection (fresh load or
 * reconnect catch-up) is never treated as a live reveal. The signal is cleared
 * as soon as a snapshot moves off that revealed poll, so returning to it later
 * does not replay the animation.
 */
export function usePollRevealSignal(
  sessionId: string,
  currentState: PublicSessionState | null,
): {
  signal: PollRevealSignal | null;
  observeSnapshot: (snapshot: PublicSessionState, delivery: SnapshotDelivery) => void;
} {
  const latestStateRef = useRef<PublicSessionState | null>(currentState);
  const nextTokenRef = useRef(0);
  const [signal, setSignal] = useState<PollRevealSignal | null>(null);

  useEffect(() => {
    latestStateRef.current = currentState;
  }, [currentState]);

  const observeSnapshot = useCallback(
    (snapshot: PublicSessionState, delivery: SnapshotDelivery) => {
      const previous = latestStateRef.current;
      if (
        previous !== null &&
        previous.session_id === snapshot.session_id &&
        snapshot.revision < previous.revision
      ) {
        return;
      }
      latestStateRef.current = snapshot;
      const liveReveal =
        delivery.live && snapshot.session_id === sessionId && isLivePollReveal(previous, snapshot);
      if (liveReveal && snapshot.current_block_id !== null) {
        nextTokenRef.current += 1;
        const nextSignal: PollRevealSignal = {
          sessionId: snapshot.session_id,
          blockId: snapshot.current_block_id,
          token: nextTokenRef.current,
        };
        setSignal(nextSignal);
        return;
      }
      setSignal((existing) => {
        if (!existing) {
          return existing;
        }
        const stillCurrent =
          snapshot.session_id === sessionId &&
          existing.sessionId === sessionId &&
          snapshot.current_block_id === existing.blockId &&
          snapshot.current_block?.state === 'revealed';
        return stillCurrent ? existing : null;
      });
    },
    [sessionId],
  );

  return { signal, observeSnapshot };
}
