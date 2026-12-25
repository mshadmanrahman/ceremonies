"use client";

import { createParticipantKey } from "@/lib/participant-key";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import usePartySocket from "partysocket/react";
import { useRoomIdentity } from "@/hooks/use-room-identity";
import type {
  EstimationState,
  EstimationEvent,
  CardValue,
} from "@/lib/state-machines/estimation";
import { trackRoomSync } from "@/lib/analytics";

interface UseEstimationRoomOptions {
  readonly roomId: string;
  readonly playerName: string;
  /** Clerk userId of the signed-in user. When set, the hook proves it to the
   *  room, so saved sessions land in that account's history. */
  readonly clerkUserId?: string | null;
}

type SaveResult = "idle" | "saving" | "saved" | "error";

interface UseEstimationRoomResult {
  readonly state: EstimationState | null;
  readonly myId: string | null;
  readonly isFacilitator: boolean;
  readonly connected: boolean;
  readonly nudgeReceived: boolean;
  readonly saveResult: SaveResult;
  readonly vote: (value: CardValue) => void;
  readonly loadTicket: (ref: string, title: string, url?: string) => void;
  readonly reveal: () => void;
  readonly discuss: () => void;
  readonly agree: (value: CardValue) => void;
  readonly nextTicket: () => void;
  readonly revote: () => void;
  readonly noEstimate: () => void;
  readonly nudge: () => void;
  readonly saveSession: (teamId?: string) => void;
  readonly transferFacilitation: (targetId: string) => void;
}

export function useEstimationRoom({
  roomId,
  playerName,
  clerkUserId,
}: UseEstimationRoomOptions): UseEstimationRoomResult {
  const [state, setState] = useState<EstimationState | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [nudgeReceived, setNudgeReceived] = useState(false);
  const [saveResult, setSaveResult] = useState<SaveResult>("idle");
  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const persistedAnonId = useMemo(() => {
    if (typeof window === "undefined") return "";
    const key = `estimation-anon-${roomId}`;
    let id = localStorage.getItem(key);
    if (!id) {
      id = createParticipantKey();
      localStorage.setItem(key, id);
    }
    return id;
  }, [roomId]);

  const socket = usePartySocket({
    host: process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:1999",
    room: roomId,
    query: { name: playerName, anonId: persistedAnonId },
    onOpen() {
      setConnected(true);
    },
    onClose() {
      setConnected(false);
    },
    onMessage(event) {
      const data = JSON.parse(event.data);
      if (data.type === "sync") {
        trackRoomSync("estimation", data.analytics);
        setState(data.state);
        setMyId(data.you);
        setNudgeReceived(false);
      } else if (data.type === "update") {
        setState(data.state);
        // Clear nudge when state changes (facilitator acted)
        setNudgeReceived(false);
      } else if (data.type === "save_result") {
        setSaveResult(data.status === "saved" ? "saved" : "error");
      } else if (data.type === "nudge") {
        setNudgeReceived(true);
        // Auto-clear nudge after 3 seconds
        setTimeout(() => setNudgeReceived(false), 3000);
      }
    },
  });

  const send = useCallback(
    (event: EstimationEvent) => {
      socket.send(JSON.stringify(event));
    },
    [socket],
  );

  const { whenIdentified } = useRoomIdentity({
    party: "estimation",
    roomId,
    clerkUserId,
    connected,
    socket,
  });

  const vote = useCallback(
    (value: CardValue) => {
      send({
        type: "CAST_VOTE",
        odiedId: myId ?? "",
        odiedName: playerName,
        value,
      });
    },
    [send, myId, playerName],
  );

  const loadTicket = useCallback(
    (ref: string, title: string, url?: string) => {
      send({
        type: "LOAD_TICKET",
        ticket: { ref, title, url },
        facilitatorId: myId ?? "",
      });
    },
    [send, myId],
  );

  const reveal = useCallback(() => {
    send({ type: "REVEAL", facilitatorId: myId ?? "" });
  }, [send, myId]);

  const discuss = useCallback(() => {
    send({ type: "START_DISCUSSION", facilitatorId: myId ?? "" });
  }, [send, myId]);

  const agree = useCallback(
    (value: CardValue) => {
      send({ type: "AGREE", facilitatorId: myId ?? "", finalEstimate: value });
    },
    [send, myId],
  );

  const nextTicket = useCallback(() => {
    send({ type: "NEXT_TICKET", facilitatorId: myId ?? "" });
  }, [send, myId]);

  const revote = useCallback(() => {
    send({ type: "REVOTE", facilitatorId: myId ?? "" });
  }, [send, myId]);

  const noEstimate = useCallback(() => {
    send({ type: "NO_ESTIMATE", facilitatorId: myId ?? "" });
  }, [send, myId]);

  const nudge = useCallback(() => {
    send({ type: "NUDGE" } as unknown as EstimationEvent);
  }, [send]);

  const saveSession = useCallback(
    (teamId?: string) => {
      setSaveResult("saving");
      // The room saves under the proven account, so prove it first.
      void whenIdentified().then(() =>
        socket.send(
          JSON.stringify({ type: "SAVE_SESSION", teamId: teamId ?? "" }),
        ),
      );
    },
    [socket, whenIdentified],
  );

  const transferFacilitation = useCallback(
    (targetId: string) => {
      send({
        type: "TRANSFER_FACILITATION",
        targetId,
        facilitatorId: myId ?? "",
      });
    },
    [send, myId],
  );

  const isFacilitator = Boolean(myId && state && state.facilitatorId === myId);

  return {
    state,
    myId,
    isFacilitator,
    connected,
    vote,
    loadTicket,
    reveal,
    discuss,
    agree,
    nextTicket,
    revote,
    noEstimate,
    nudge,
    nudgeReceived,
    saveSession,
    saveResult,
    transferFacilitation,
  };
}
