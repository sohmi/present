import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MockWebSocket } from '../test/mockWebSocket';
import { useRevisionedSocket, websocketUrl } from './ws';

interface TestSnapshot {
  revision: number;
  label: string;
}

describe('revision-guarded WebSocket hook', () => {
  beforeEach(() => {
    MockWebSocket.reset();
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('builds a same-origin WebSocket URL', () => {
    expect(websocketUrl('/ws/v1/host/abc')).toBe('ws://localhost:3000/ws/v1/host/abc');
  });

  it('applies snapshots only when revision is greater than or equal to the highest applied', () => {
    const onSnapshot = vi.fn<(snapshot: TestSnapshot) => void>();
    const { result } = renderHook(() =>
      useRevisionedSocket<TestSnapshot>({ path: '/ws/v1/host/s1', onSnapshot }),
    );

    expect(result.current).toBe('connecting');
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/host/s1');

    act(() => socket.open());
    expect(result.current).toBe('open');

    act(() => socket.emit({ revision: 5, label: 'five' }));
    act(() => socket.emit({ revision: 4, label: 'stale' }));
    act(() => socket.emit({ revision: 5, label: 'five-again' }));
    act(() => socket.emit({ revision: 6, label: 'six' }));
    act(() => socket.emitRaw('not json'));
    act(() => socket.emit({ revision: '7', label: 'bad revision' }));
    act(() => socket.emit({ label: 'missing revision' }));

    expect(onSnapshot.mock.calls).toEqual([
      [{ revision: 5, label: 'five' }, { live: false }],
      [{ revision: 5, label: 'five-again' }, { live: true }],
      [{ revision: 6, label: 'six' }, { live: true }],
    ]);
  });

  it('reconnects with backoff, keeps the revision high-water mark, and cleans up on unmount', () => {
    vi.useFakeTimers();
    const onSnapshot = vi.fn<(snapshot: TestSnapshot) => void>();
    const { result, unmount } = renderHook(() =>
      useRevisionedSocket<TestSnapshot>({
        path: '/ws/v1/public/s1',
        onSnapshot,
        reconnectBaseMs: 500,
        reconnectMaxMs: 2_000,
      }),
    );

    const first = MockWebSocket.latest();
    act(() => first.open());
    act(() => first.emit({ revision: 8, label: 'eight' }));
    expect(onSnapshot).toHaveBeenCalledTimes(1);

    act(() => first.serverClose());
    expect(result.current).toBe('reconnecting');
    expect(MockWebSocket.instances).toHaveLength(1);

    act(() => vi.advanceTimersByTime(500));
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = MockWebSocket.latest();

    // A second failure before the socket opens backs off exponentially (1000 ms).
    act(() => second.serverClose());
    act(() => vi.advanceTimersByTime(999));
    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    expect(MockWebSocket.instances).toHaveLength(3);
    const third = MockWebSocket.latest();
    act(() => third.open());
    expect(result.current).toBe('open');

    // Reconnect does not reset the revision guard: an older snapshot is still ignored.
    act(() => third.emit({ revision: 7, label: 'old' }));
    act(() => third.emit({ revision: 9, label: 'nine' }));
    // The first accepted snapshot on the new connection is a catch-up sync, not a live push.
    act(() => third.emit({ revision: 9, label: 'nine-again' }));
    expect(onSnapshot.mock.calls).toEqual([
      [{ revision: 8, label: 'eight' }, { live: false }],
      [{ revision: 9, label: 'nine' }, { live: false }],
      [{ revision: 9, label: 'nine-again' }, { live: true }],
    ]);

    unmount();
    expect(third.closedByClient).toBe(true);
    act(() => vi.advanceTimersByTime(10_000));
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it('closes without reconnecting when disabled or the path becomes null', () => {
    const onSnapshot = vi.fn<(snapshot: TestSnapshot) => void>();
    const { rerender, result } = renderHook(
      ({ path }: { path: string | null }) =>
        useRevisionedSocket<TestSnapshot>({ path, onSnapshot }),
      { initialProps: { path: '/ws/v1/public/s1' as string | null } },
    );
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    expect(result.current).toBe('open');

    rerender({ path: null });
    expect(socket.closedByClient).toBe(true);
    expect(result.current).toBe('closed');
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});
