"use client";

import { useCallback, useEffect, useRef } from "react";
import type { RoomParty } from "@/lib/room-pass";

/** After this the room treats the person as a guest, so nobody is stuck waiting. */
const GIVE_UP_MS = 4_000;

/**
 * Proves the signed-in account to the room each time the socket connects.
 * `whenIdentified` resolves once that is done, or at once for a guest: wait for
 * it before anything that records who did it. `identify` does it again. Both
 * resolve to whether the proof was sent.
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
}): {
  readonly whenIdentified: () => Promise<boolean>;
  readonly identify: () => Promise<boolean>;
} {
  const settled = useRef<Promise<boolean>>(Promise.resolve(false));

  const prove = useCallback(
    async (controller: AbortController) => {
      const timer = setTimeout(() => controller.abort(), GIVE_UP_MS);
      try {
        const res = await fetch(
          `/api/room-pass?${new URLSearchParams({ party, room: roomId })}`,
          { signal: controller.signal },
        );
        if (!res.ok) return false;
        const { pass } = (await res.json()) as { pass: string };
        if (controller.signal.aborted) return false;
        socket.send(JSON.stringify({ type: "IDENTIFY", pass }));
        return true;
      } catch {
        // Offline, timed out or replaced by a newer connection: stay a guest.
        return false;
      } finally {
        clearTimeout(timer);
      }
    },
    [party, roomId, socket],
  );

  useEffect(() => {
    if (!connected || !clerkUserId) return;
    const controller = new AbortController();
    settled.current = prove(controller);
    return () => controller.abort();
  }, [prove, clerkUserId, connected]);

  return {
    whenIdentified: useCallback(() => settled.current, []),
    identify: useCallback(() => {
      settled.current = prove(new AbortController());
      return settled.current;
    }, [prove]),
  };
}
