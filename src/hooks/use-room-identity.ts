"use client";

import { useCallback, useEffect, useRef } from "react";
import type { RoomParty } from "@/lib/room-pass";

/** After this the room treats the person as a guest, so nobody is stuck waiting. */
const GIVE_UP_MS = 4_000;

/**
 * Proves the signed-in account to the room each time the socket connects.
 * Returns a function that resolves once that is done, or at once for a guest.
 * Wait for it before anything that records who did it.
 */
export function useRoomIdentity({
  party,
  roomId,
  clerkUserId,
  connected,
  socket,
}: {
  readonly party: RoomParty;
  readonly roomId: string;
  readonly clerkUserId?: string | null;
  readonly connected: boolean;
  readonly socket: { send: (message: string) => void };
}): () => Promise<void> {
  const settled = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!connected || !clerkUserId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GIVE_UP_MS);

    settled.current = (async () => {
      try {
        const res = await fetch(
          `/api/room-pass?${new URLSearchParams({ party, room: roomId })}`,
          { signal: controller.signal },
        );
        if (!res.ok) return;
        const { pass } = (await res.json()) as { pass: string };
        if (!controller.signal.aborted) {
          socket.send(JSON.stringify({ type: "IDENTIFY", pass }));
        }
      } catch {
        // Offline, timed out or replaced by a newer connection: stay a guest.
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [party, roomId, clerkUserId, connected, socket]);

  return useCallback(() => settled.current, []);
}
