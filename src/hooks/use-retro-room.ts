"use client";

import { createParticipantKey } from "@/lib/participant-key";
import { useState, useCallback, useRef, useEffect } from "react";
import usePartySocket from "partysocket/react";
import { useRoomIdentity } from "@/hooks/use-room-identity";
import type {
  RetroState,
  CardCategory,
  CardPosition,
  CursorPosition,
  PreviousAction,
} from "@/lib/state-machines/retro";
import { canClaimFacilitation } from "@/lib/state-machines/retro";
import { rememberRoom } from "@/lib/recent-rooms";
import { trackRoomSync } from "@/lib/analytics";

interface UseRetroRoomOptions {
  readonly roomId: string;
  readonly playerName: string;
  /** Clerk userId of the signed-in user. When set, the hook proves it to the
   *  room, which can then give the creator facilitation back. */
  readonly clerkUserId?: string | null;
}

interface UseRetroRoomResult {
  readonly state: RetroState | null;
  readonly myId: string | null;
  readonly myAnonymousId: string | null;
  readonly isFacilitator: boolean;
  readonly connected: boolean;

  /** Number of other participants currently typing (excludes self). */
  readonly typingOthers: number;
  /** Notify the server that this participant started typing. */
  readonly startTyping: () => void;
  /** Notify the server that this participant stopped typing. */
  readonly stopTyping: () => void;

  // Lobby
  readonly startRetro: (options?: {
    teamId?: string;
    previousActions?: ReadonlyArray<PreviousAction>;
  }) => void;

  // Haunting
  readonly markAction: (actionId: string, done: boolean) => void;

  // Phase control
  readonly advancePhase: () => void;

  // Writing (anonymous)
  readonly addCard: (category: CardCategory, text: string) => void;
  readonly editCard: (cardId: string, text: string) => void;
  readonly removeCard: (cardId: string) => void;

  // Grouping (canvas)
  readonly moveCardPosition: (cardId: string, x: number, y: number) => void;
  readonly scatterCards: (positions: Record<string, CardPosition>) => void;
  readonly sendCursor: (x: number, y: number) => void;
  readonly cursors: ReadonlyMap<string, CursorPosition>;
  readonly createGroup: (
    label: string,
    cardIds?: ReadonlyArray<string>,
  ) => void;
  readonly renameGroup: (groupId: string, label: string) => void;
  readonly moveCardToGroup: (cardId: string, groupId: string) => void;
  readonly removeCardFromGroup: (cardId: string, groupId: string) => void;

  // Voting
  readonly castVote: (groupId: string) => void;
  readonly removeVote: (groupId: string) => void;
  readonly myVoteCount: number;

  // Discussion
  readonly setTimer: (seconds: number) => void;
  readonly toggleTimer: () => void;
  readonly nextTopic: () => void;

  // Committing
  readonly addActionItem: (
    text: string,
    assignees: ReadonlyArray<string>,
    groupId?: string | null,
  ) => void;
  readonly removeActionItem: (itemId: string) => void;
  readonly updateActionItem: (
    itemId: string,
    text?: string,
    assignees?: ReadonlyArray<string>,
  ) => void;

  // Close
  readonly closeRetro: () => void;

  // Facilitation transfer
  readonly transferFacilitation: (targetId: string) => void;

  // Rename (facilitator only, enforced server-side)
  readonly renameRetro: (title: string) => void;

  // Pause and resume
  readonly pauseRetro: () => void;
  readonly resumeRetro: () => void;

  /** True when the facilitator is offline. */
  readonly facilitatorAway: boolean;
  /** True when this participant may take over facilitation right now. */
  readonly canClaim: boolean;
  readonly claimFacilitation: () => void;

  /** True if the automatic DB save after closing failed. Show recovery UI. */
  readonly saveFailed: boolean;
  readonly retrySave: () => void;
}

const HEARTBEAT_MS = 20_000;

function generateId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function useRetroRoom({
  roomId,
  playerName,
  clerkUserId,
}: UseRetroRoomOptions): UseRetroRoomResult {
  const [state, setState] = useState<RetroState | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [myAnonymousId, setMyAnonymousId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [cursors, setCursors] = useState<ReadonlyMap<string, CursorPosition>>(
    new Map(),
  );
  const [typingParticipantIds, setTypingParticipantIds] = useState<
    ReadonlyArray<string>
  >([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Remember this room so the homepage can offer it again later.
  const phase = state?.phase;
  const paused = Boolean(state?.paused);
  const title = state?.title ?? null;
  useEffect(() => {
    if (!phase) return;
    rememberRoom({ id: roomId, phase, paused, title });
  }, [roomId, phase, paused, title]);

  // Persist anonymousId across reconnects so the user keeps ownership of their cards
  const persistedAnonId = (() => {
    if (typeof window === "undefined") return "";
    const key = `retro-anon-${roomId}`;
    let id = localStorage.getItem(key);
    if (!id) {
      id = createParticipantKey();
      localStorage.setItem(key, id);
    }
    return id;
  })();

  const socket = usePartySocket({
    host: process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:1999",
    party: "retro",
    room: roomId,
    query: {
      name: playerName,
      anonId: persistedAnonId,
    },
    onOpen() {
      setConnected(true);
    },
    onClose() {
      setConnected(false);
    },
    onMessage(event) {
      const data = JSON.parse(event.data);
      if (data.type === "sync") {
        trackRoomSync("retro", data.analytics);
        setState(data.state);
        setMyId(data.you);
        setMyAnonymousId(data.anonymousId);
      } else if (data.type === "update") {
        setState(data.state);
      } else if (data.type === "cursor") {
        setCursors((prev) => {
          const next = new Map(prev);
          next.set(data.participantId, {
            participantId: data.participantId,
            name: data.name,
            x: data.x,
            y: data.y,
          });
          return next;
        });
      } else if (data.type === "typing_update") {
        setTypingParticipantIds(data.participantIds as string[]);
      } else if (data.type === "save_error") {
        setSaveFailed(true);
      }
    },
  });

  const send = useCallback(
    (event: Record<string, unknown>) => {
      socket.send(JSON.stringify(event));
    },
    [socket],
  );

  // Office proxies close WebSockets that stay quiet for 30-60 seconds, which
  // made people drop out and rejoin mid-retro. A small heartbeat keeps it open.
  useEffect(() => {
    if (!connected) return;
    const id = setInterval(() => send({ type: "PING" }), HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [connected, send]);

  const { whenIdentified, identify } = useRoomIdentity({
    party: "retro",
    roomId,
    clerkUserId,
    connected,
    socket,
  });

  // ── Saving ──
  // The room saves a closed retro as soon as its facilitator has proven their
  // account. If the proof could not be sent, the room never hears about it, so
  // say here that nothing was saved.
  const waitingToSave =
    phase === "closed" &&
    !state?.saved &&
    state?.facilitatorId === myId &&
    connected &&
    Boolean(clerkUserId);
  useEffect(() => {
    if (!waitingToSave) return;
    let current = true;
    void whenIdentified().then((sent) => {
      if (current && !sent) setSaveFailed(true);
    });
    return () => {
      current = false;
    };
  }, [waitingToSave, whenIdentified]);

  const retrySave = useCallback(() => {
    setSaveFailed(false);
    void identify().then((sent) => {
      if (!sent) setSaveFailed(true);
    });
  }, [identify]);

  // ── Lobby ──

  const startRetro = useCallback(
    (options?: {
      teamId?: string;
      previousActions?: ReadonlyArray<PreviousAction>;
    }) => {
      // The room records the proven account as the creator, so prove it first.
      void whenIdentified().then(() =>
        send({
          type: "START_RETRO",
          facilitatorId: myId,
          teamId: options?.teamId,
          previousActions: options?.previousActions,
        }),
      );
    },
    [send, myId, whenIdentified],
  );

  // ── Haunting ──

  const markAction = useCallback(
    (actionId: string, done: boolean) => {
      send({ type: "MARK_ACTION", facilitatorId: myId, actionId, done });
    },
    [send, myId],
  );

  // ── Phase control ──

  const advancePhase = useCallback(() => {
    send({ type: "ADVANCE_PHASE", facilitatorId: myId });
  }, [send, myId]);

  // ── Writing ──

  const addCard = useCallback(
    (category: CardCategory, text: string) => {
      send({ type: "ADD_CARD", category, text });
    },
    [send],
  );

  const editCard = useCallback(
    (cardId: string, text: string) => {
      send({ type: "EDIT_CARD", cardId, text });
    },
    [send],
  );

  const removeCard = useCallback(
    (cardId: string) => {
      send({ type: "REMOVE_CARD", cardId, anonymousId: myAnonymousId });
    },
    [send, myAnonymousId],
  );

  const startTyping = useCallback(() => {
    send({ type: "TYPING_START" });
  }, [send]);

  const stopTyping = useCallback(() => {
    send({ type: "TYPING_STOP" });
  }, [send]);

  // ── Grouping (canvas) ──

  const moveCardPosition = useCallback(
    (cardId: string, x: number, y: number) => {
      send({ type: "MOVE_CARD_POSITION", cardId, x, y });
    },
    [send],
  );

  const scatterCards = useCallback(
    (positions: Record<string, CardPosition>) => {
      send({ type: "SCATTER_CARDS", positions });
    },
    [send],
  );

  const sendCursor = useCallback(
    (x: number, y: number) => {
      send({ type: "CURSOR_MOVE", x, y });
    },
    [send],
  );

  const createGroup = useCallback(
    (label: string, cardIds?: ReadonlyArray<string>) => {
      send({
        type: "CREATE_GROUP",
        group: {
          id: generateId(),
          label,
          cardIds: cardIds ?? [],
          voteCount: 0,
        },
      });
    },
    [send],
  );

  const renameGroup = useCallback(
    (groupId: string, label: string) => {
      send({ type: "RENAME_GROUP", groupId, label, facilitatorId: myId });
    },
    [send, myId],
  );

  const moveCardToGroup = useCallback(
    (cardId: string, groupId: string) => {
      send({ type: "MOVE_CARD_TO_GROUP", cardId, groupId });
    },
    [send],
  );

  const removeCardFromGroup = useCallback(
    (cardId: string, groupId: string) => {
      send({ type: "REMOVE_CARD_FROM_GROUP", cardId, groupId });
    },
    [send],
  );

  // ── Voting ──

  const castVote = useCallback(
    (groupId: string) => {
      send({ type: "CAST_VOTE", odiedId: myId, groupId });
    },
    [send, myId],
  );

  const removeVote = useCallback(
    (groupId: string) => {
      send({ type: "REMOVE_VOTE", odiedId: myId, groupId });
    },
    [send, myId],
  );

  const myVoteCount =
    state?.votes.filter((v) => v.odiedId === myId).length ?? 0;

  // ── Discussion ──

  const setTimer = useCallback(
    (seconds: number) => {
      send({ type: "SET_TIMER", facilitatorId: myId, seconds });
    },
    [send, myId],
  );

  const toggleTimer = useCallback(() => {
    send({ type: "TOGGLE_TIMER", facilitatorId: myId });
  }, [send, myId]);

  const nextTopic = useCallback(() => {
    send({ type: "NEXT_TOPIC", facilitatorId: myId });
  }, [send, myId]);

  // ── Committing ──

  const addActionItem = useCallback(
    (
      text: string,
      assignees: ReadonlyArray<string>,
      groupId?: string | null,
    ) => {
      send({
        type: "ADD_ACTION_ITEM",
        item: {
          id: generateId(),
          text,
          assignees,
          groupId: groupId ?? null,
          createdAt: Date.now(),
        },
      });
    },
    [send],
  );

  const removeActionItem = useCallback(
    (itemId: string) => {
      send({ type: "REMOVE_ACTION_ITEM", facilitatorId: myId, itemId });
    },
    [send, myId],
  );

  const updateActionItem = useCallback(
    (itemId: string, text?: string, assignees?: ReadonlyArray<string>) => {
      send({ type: "UPDATE_ACTION_ITEM", itemId, text, assignees });
    },
    [send],
  );

  // ── Close ──

  const closeRetro = useCallback(() => {
    send({ type: "CLOSE_RETRO", facilitatorId: myId });
  }, [send, myId]);

  const transferFacilitation = useCallback(
    (targetId: string) => {
      send({ type: "TRANSFER_FACILITATION", targetId, facilitatorId: myId });
    },
    [send, myId],
  );

  const renameRetro = useCallback(
    (title: string) => {
      send({ type: "RENAME_RETRO", title, facilitatorId: myId });
    },
    [send, myId],
  );

  const pauseRetro = useCallback(() => {
    send({ type: "PAUSE_RETRO", facilitatorId: myId });
  }, [send, myId]);

  const resumeRetro = useCallback(() => {
    send({ type: "RESUME_RETRO", facilitatorId: myId });
  }, [send, myId]);

  const claimFacilitation = useCallback(() => {
    // The server overwrites both fields with the sender's ID and its own clock.
    send({ type: "CLAIM_FACILITATION", participantId: myId, now: Date.now() });
  }, [send, myId]);

  const isFacilitator = Boolean(myId && state && state.facilitatorId === myId);

  const facilitatorAway = Boolean(
    state &&
      state.phase !== "closed" &&
      state.facilitatorId &&
      !state.participants.some((p) => p.id === state.facilitatorId),
  );

  // Re-check claim eligibility every few seconds while the facilitator is away,
  // so the button appears once the grace period passes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!facilitatorAway) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [facilitatorAway]);

  const canClaim = Boolean(
    myId && state && canClaimFacilitation(state, myId, now),
  );

  // Count participants typing, excluding self. Never includes names.
  const typingOthers = typingParticipantIds.filter((id) => id !== myId).length;

  return {
    state,
    myId,
    myAnonymousId,
    isFacilitator,
    connected,
    typingOthers,
    startTyping,
    stopTyping,
    startRetro,
    markAction,
    advancePhase,
    addCard,
    editCard,
    removeCard,
    moveCardPosition,
    scatterCards,
    sendCursor,
    cursors,
    createGroup,
    renameGroup,
    moveCardToGroup,
    removeCardFromGroup,
    castVote,
    removeVote,
    myVoteCount,
    setTimer,
    toggleTimer,
    nextTopic,
    addActionItem,
    removeActionItem,
    updateActionItem,
    transferFacilitation,
    renameRetro,
    pauseRetro,
    resumeRetro,
    facilitatorAway,
    canClaim,
    claimFacilitation,
    closeRetro,
    saveFailed,
    retrySave,
  };
}
