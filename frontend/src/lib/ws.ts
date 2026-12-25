import { useEffect, useRef, useState } from 'react';

export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface RevisionedSnapshot {
  revision: number;
}

const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 8_000;

export function websocketUrl(path: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${path}`;
}

export function parseRevisionedSnapshot<T extends RevisionedSnapshot>(data: unknown): T | null {
  if (typeof data !== 'string') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const revision = (parsed as { revision?: unknown }).revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    return null;
  }
  return parsed as T;
}

export interface SnapshotDelivery {
  /**
   * False for the first snapshot on each socket (initial sync or reconnect
   * catch-up); true for later pushes received while that connection stays open.
   */
  live: boolean;
}

export interface UseRevisionedSocketOptions<T extends RevisionedSnapshot> {
  /** Same-origin path such as `/ws/v1/host/<id>`; null disables the socket. */
  path: string | null;
  onSnapshot: (snapshot: T, delivery: SnapshotDelivery) => void;
  enabled?: boolean;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

/**
 * Same-origin WebSocket with reconnect/backoff and the snapshot revision guard
 * (PLAN.md §7): a snapshot is applied only when `revision >= highest applied`.
 */
export function useRevisionedSocket<T extends RevisionedSnapshot>(
  options: UseRevisionedSocketOptions<T>,
): SocketStatus {
  const {
    path,
    onSnapshot,
    enabled = true,
    reconnectBaseMs = DEFAULT_RECONNECT_BASE_MS,
    reconnectMaxMs = DEFAULT_RECONNECT_MAX_MS,
  } = options;

  const onSnapshotRef = useRef(onSnapshot);
  const [statusState, setStatusState] = useState<{
    path: string | null;
    status: SocketStatus;
  }>({ path: null, status: 'closed' });

  useEffect(() => {
    onSnapshotRef.current = onSnapshot;
  }, [onSnapshot]);

  const activePath = enabled ? path : null;

  useEffect(() => {
    const targetPath = activePath;
    if (!targetPath) {
      return;
    }
    let disposed = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | null = null;
    let attempt = 0;
    let highestRevision: number | null = null;

    function scheduleReconnect(socketPath: string) {
      const delay = Math.min(reconnectBaseMs * 2 ** attempt, reconnectMaxMs);
      attempt += 1;
      setStatusState({ path: socketPath, status: 'reconnecting' });
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect(socketPath);
      }, delay);
    }

    function connect(socketPath: string) {
      if (disposed) {
        return;
      }
      const current = new WebSocket(websocketUrl(socketPath));
      socket = current;
      let firstAcceptedOnConnection = true;

      current.onopen = () => {
        if (disposed || socket !== current) {
          return;
        }
        attempt = 0;
        setStatusState({ path: socketPath, status: 'open' });
      };

      current.onmessage = (event: MessageEvent) => {
        if (disposed || socket !== current) {
          return;
        }
        const snapshot = parseRevisionedSnapshot<T>(event.data);
        if (!snapshot) {
          return;
        }
        if (highestRevision !== null && snapshot.revision < highestRevision) {
          return;
        }
        highestRevision = snapshot.revision;
        const live = !firstAcceptedOnConnection;
        firstAcceptedOnConnection = false;
        onSnapshotRef.current(snapshot, { live });
      };

      current.onerror = () => {
        // The close handler that follows schedules the reconnect.
      };

      current.onclose = () => {
        if (disposed || socket !== current) {
          return;
        }
        socket = null;
        scheduleReconnect(socketPath);
      };
    }

    connect(targetPath);

    return () => {
      disposed = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (socket !== null) {
        const closing = socket;
        socket = null;
        closing.onopen = null;
        closing.onmessage = null;
        closing.onclose = null;
        closing.onerror = null;
        closing.close();
      }
    };
  }, [activePath, reconnectBaseMs, reconnectMaxMs]);

  if (!activePath) {
    return 'closed';
  }
  return statusState.path === activePath ? statusState.status : 'connecting';
}
