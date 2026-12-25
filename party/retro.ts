import { Server, type Connection, type ConnectionContext } from "partyserver";
import {
  createInitialState,
  getVotingStatus,
  transition,
  type RetroState,
  type RetroEvent,
  type RetroCard,
} from "../src/lib/state-machines/retro";
import { claimSyncAnalytics, markExistingRoom } from "./analytics";
import { loadSalt, migrateId, publicIdFor } from "./identity";
import { readRoomPass } from "../src/lib/room-pass";

/**
 * PartyServer (Cloudflare Durable Object) server for retro rooms.
 *
 * Same architecture as estimation: clients send events, server runs
 * transition(), broadcasts new state. Server is single source of truth.
 *
 * ANONYMITY: During writing phase, the server strips the sender's
 * real identity and assigns a random anonymousId. The mapping is NEVER
 * broadcast. Typing indicators are ephemeral: each client learns how many
 * others are typing, never who (no names, no participantIds). Typing state is never persisted to storage.
 */

interface ConnectionState {
  participantId: string;
  participantName: string;
  anonymousId: string; // public id, sent only to its owner on cards and votes
  userId: string | null; // Clerk userId proven by a room pass, null until then
}

function generateId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/**
 * How long a participant whose last socket dropped stays in the room. Office
 * proxies and flaky wifi cut WebSockets for a second or two; without a grace
 * period everyone else saw that person vanish and reappear.
 */
const LEAVE_GRACE_MS = 15_000;

export class RetroServer extends Server<Env> {
  state: RetroState = createInitialState("");
  timerInterval: ReturnType<typeof setInterval> | null = null;
  private saving = false;
  private salt = "";
  /** Ephemeral set of participantIds currently typing. Never persisted. */
  private typingParticipants: Set<string> = new Set();
  /** Leave timers for participants inside the grace period. Never persisted. */
  private pendingLeaves = new Map<string, ReturnType<typeof setTimeout>>();

  async onStart() {
    this.salt = await loadSalt(this.ctx.storage);
    const saved = await this.ctx.storage.get<RetroState>("state");
    if (saved) {
      await markExistingRoom(this.ctx.storage);
      // Nobody is connected when the room wakes up. A leave timer can be lost
      // if the room was evicted mid-grace, so clear the list here and start
      // the claim clock if the facilitator was still listed.
      const facilitatorWasListed = saved.participants.some(
        (p) => p.id === saved.facilitatorId,
      );
      // Migrate old state that may not have cardPositions or renamedLabels
      this.state = {
        ...this.withPublicIds(saved),
        participants: [],
        facilitatorAwaySince:
          facilitatorWasListed && saved.facilitatorAwaySince == null
            ? Date.now()
            : saved.facilitatorAwaySince,
        cardPositions: saved.cardPositions ?? {},
        renamedLabels: saved.renamedLabels ?? {},
      };
      // Resume timer if it was running
      if (
        this.state.phase === "discussing" &&
        this.state.discussion.timerRunning
      ) {
        this.startTimerInterval();
      }
    }
  }

  async onConnect(conn: Connection, ctx: ConnectionContext) {
    const url = new URL(ctx.request.url);
    const name = url.searchParams.get("name") ?? "Anonymous";
    // The client's persisted key is private. The public id made from it is stable,
    // so a reconnect keeps their cards and does not transfer facilitation to
    // whoever happens to join next. Never send privateKey to any client.
    const privateKey = url.searchParams.get("anonId") || crypto.randomUUID();
    const anonymousId = publicIdFor(privateKey, this.salt);
    const participantId = anonymousId;

    conn.setState({
      participantId,
      participantName: name,
      anonymousId,
      userId: null, // an account only counts once IDENTIFY proves it
    } satisfies ConnectionState);

    // Back within the grace period: they never left as far as others can see.
    this.cancelPendingLeave(participantId);

    // Add participant
    this.state = transition(this.state, {
      type: "PARTICIPANT_JOIN",
      participant: { id: participantId, name, joinedAt: Date.now() },
    });

    // Assign the facilitator when a room/session starts. After that,
    // facilitation only changes via an explicit TRANSFER_FACILITATION event.
    // The retro's creator may reclaim it once they prove their account (see
    // identify). Never hand it to whoever happens to reconnect first after
    // every socket drops.
    if (!this.state.facilitatorId) {
      this.state = { ...this.state, facilitatorId: participantId };
    }

    // The facilitator is back, so nobody may claim facilitation now.
    if (this.state.facilitatorId === participantId) {
      this.state = { ...this.state, facilitatorAwaySince: null };
    }

    await this.persist();
    const analytics = await claimSyncAnalytics(this.ctx.storage, privateKey);

    // Send full state + identity to new connection
    conn.send(
      JSON.stringify({
        type: "sync",
        state: this.viewFor(anonymousId),
        you: participantId,
        anonymousId, // so client knows which cards are "theirs"
        analytics,
      }),
    );

    // Broadcast updated state to everyone
    this.broadcastState();
  }

  async onMessage(sender: Connection, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }

    const connState = sender.state as ConnectionState | undefined;
    if (!connState) return;

    // ── Heartbeat: keeps proxies from closing a quiet socket ──
    if (parsed.type === "PING") {
      sender.send(JSON.stringify({ type: "pong" }));
      return;
    }

    // ── Signed-in account, proven by a pass from the site ──
    if (parsed.type === "IDENTIFY") {
      await this.identify(sender, connState, parsed.pass);
      return;
    }

    // ── Cursor position (transient, not persisted) ──
    if (parsed.type === "CURSOR_MOVE") {
      // Broadcast cursor to everyone except sender
      this.broadcast(
        JSON.stringify({
          type: "cursor",
          participantId: connState.participantId,
          name: connState.participantName,
          x: parsed.x,
          y: parsed.y,
        }),
        [sender.id],
      );
      return;
    }

    // ── Typing indicators (ephemeral, never persisted, never includes names) ──
    if (parsed.type === "TYPING_START") {
      this.typingParticipants.add(connState.participantId);
      this.broadcastTyping();
      return;
    }
    if (parsed.type === "TYPING_STOP") {
      this.typingParticipants.delete(connState.participantId);
      this.broadcastTyping();
      return;
    }

    let event = parsed as RetroEvent;

    // ── Anonymity enforcement for ADD_CARD ──
    // Client sends category + text. Server assigns anonymous ID and card ID.
    if (event.type === "ADD_CARD") {
      const clientEvent = event as unknown as {
        type: "ADD_CARD";
        category: RetroCard["category"];
        text: string;
      };
      event = {
        type: "ADD_CARD",
        card: {
          id: generateId(),
          category: clientEvent.category,
          text: clientEvent.text,
          anonymousId: connState.anonymousId,
          createdAt: Date.now(),
        },
      };
    }

    // Inject anonymousId for EDIT_CARD (only author can edit)
    if (event.type === "EDIT_CARD") {
      event = { ...event, anonymousId: connState.anonymousId };
    }

    // Inject anonymousId for REMOVE_CARD (only author can remove)
    if (event.type === "REMOVE_CARD") {
      event = { ...event, anonymousId: connState.anonymousId };
    }

    // Inject sender's real ID for votes (for dedup / limit)
    if (event.type === "CAST_VOTE" || event.type === "REMOVE_VOTE") {
      event = { ...event, odiedId: connState.participantId };
    }

    // Inject facilitatorId for facilitator actions
    if ("facilitatorId" in event && connState) {
      event = { ...event, facilitatorId: connState.participantId };
    }

    // The creator is the sender's proven account, never what the browser says
    if (event.type === "START_RETRO") {
      event = { ...event, createdBy: connState.userId ?? undefined };
    }

    // Claims use the sender's real ID and the server clock, never the client's
    if (event.type === "CLAIM_FACILITATION") {
      event = { ...event, participantId: connState.participantId, now: Date.now() };
    }

    const nextState = transition(this.state, event);

    if (nextState !== this.state) {
      // Handle timer lifecycle
      const wasDiscussing = this.state.phase === "discussing";
      const isDiscussing = nextState.phase === "discussing";

      if (
        isDiscussing &&
        nextState.discussion.timerRunning &&
        !this.timerInterval
      ) {
        this.startTimerInterval();
      } else if (
        isDiscussing &&
        !nextState.discussion.timerRunning &&
        this.timerInterval
      ) {
        this.stopTimerInterval();
      } else if (!isDiscussing && this.timerInterval) {
        this.stopTimerInterval();
      }

      const justClosed =
        nextState.phase === "closed" && this.state.phase !== "closed";

      this.state = nextState;
      await this.persist();
      this.broadcastState();

      // Only the facilitator can close, so the sender is the facilitator. If
      // they are signed out, the retro waits in the room until they sign in.
      if (justClosed && connState.userId) {
        await this.saveToHistory(connState.userId);
      }
    }
  }

  async onClose(conn: Connection) {
    const connState = conn.state as ConnectionState | undefined;
    if (connState) {
      // Remove from typing set and broadcast if they were typing when they disconnected
      if (this.typingParticipants.has(connState.participantId)) {
        this.typingParticipants.delete(connState.participantId);
        this.broadcastTyping();
      }

      // A reconnect can briefly overlap the old socket, and a dropped socket
      // usually comes back within seconds. Only remove the participant once no
      // live socket for them remains after the grace period.
      // Do not auto-transfer facilitation when the facilitator disconnects.
      // They can reclaim it on reconnect because participantId is stable; any
      // handoff should be a deliberate TRANSFER_FACILITATION action.
      if (!this.isParticipantConnected(connState.participantId)) {
        this.scheduleLeave(connState.participantId, Date.now());
      }
    }
  }

  private scheduleLeave(participantId: string, droppedAt: number) {
    this.cancelPendingLeave(participantId);
    const timer = setTimeout(async () => {
      this.pendingLeaves.delete(participantId);
      if (this.isParticipantConnected(participantId)) return;
      this.state = transition(this.state, {
        type: "PARTICIPANT_LEAVE",
        participantId,
      });
      // The claim clock starts from when the facilitator's last socket dropped.
      if (participantId === this.state.facilitatorId) {
        this.state = { ...this.state, facilitatorAwaySince: droppedAt };
      }
      await this.persist();
      this.broadcastState();
    }, LEAVE_GRACE_MS);
    this.pendingLeaves.set(participantId, timer);
  }

  private cancelPendingLeave(participantId: string) {
    const timer = this.pendingLeaves.get(participantId);
    if (timer) {
      clearTimeout(timer);
      this.pendingLeaves.delete(participantId);
    }
  }

  async onRequest(req: Request): Promise<Response> {
    if (req.method === "GET") {
      // Phase only, readable from the app's homepage to drop closed rooms.
      if (new URL(req.url).searchParams.has("status")) {
        return new Response(
          JSON.stringify({
            phase: this.state.phase,
            paused: Boolean(this.state.paused),
            title: this.state.title ?? null,
          }),
          {
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            },
          },
        );
      }
      return new Response(JSON.stringify(this.viewFor(null)), {
        headers: { "Content-Type": "application/json" },
      });
    }
    if (req.method === "POST") {
      const body = (await req.json()) as { action?: string };
      if (body.action === "reset") {
        const secret = this.env.INTERNAL_API_SECRET;
        if (!secret || req.headers.get("X-Internal-Secret") !== secret) {
          return new Response("Unauthorized", { status: 401 });
        }
        this.state = createInitialState("");
        this.stopTimerInterval();
        await this.persist();
        this.broadcastState();
        return new Response("OK");
      }
      // Restore a room exported from another host (e.g. the old PartyKit deploy).
      if (body.action === "import") {
        const secret = this.env.INTERNAL_API_SECRET;
        if (!secret || req.headers.get("X-Internal-Secret") !== secret) {
          return new Response("Unauthorized", { status: 401 });
        }
        const saved = (body as { state?: RetroState }).state;
        if (!saved?.phase) {
          return new Response("Missing state", { status: 400 });
        }
        this.state = {
          ...this.withPublicIds(saved),
          cardPositions: saved.cardPositions ?? {},
          renamedLabels: saved.renamedLabels ?? {},
        };
        this.stopTimerInterval();
        if (
          this.state.phase === "discussing" &&
          this.state.discussion.timerRunning
        ) {
          this.startTimerInterval();
        }
        await this.persist();
        await markExistingRoom(this.ctx.storage);
        this.broadcastState();
        return new Response("OK");
      }
    }
    return new Response("Not found", { status: 404 });
  }

  // ── Timer ──

  private startTimerInterval() {
    this.stopTimerInterval();
    this.timerInterval = setInterval(async () => {
      const nextState = transition(this.state, { type: "TICK_TIMER" });
      if (nextState !== this.state) {
        this.state = nextState;
        // Only persist every 5 seconds to reduce writes
        if (this.state.discussion.timerRemaining % 5 === 0) {
          await this.persist();
        }
        this.broadcastState();
      }
      // Auto-stop when timer hits 0
      if (this.state.discussion.timerRemaining <= 0) {
        this.state = {
          ...this.state,
          discussion: { ...this.state.discussion, timerRunning: false },
        };
        this.stopTimerInterval();
        await this.persist();
        this.broadcastState();
      }
    }, 1000);
  }

  private stopTimerInterval() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  // ── DB Persistence ──

  /**
   * Save the closed retro under the facilitator's proven account. Callers must
   * have checked that `userId` belongs to the facilitator. Only the facilitator
   * hears about a failure, because only they can try again.
   */
  private async saveToHistory(userId: string) {
    if (this.state.phase !== "closed" || this.state.saved || this.saving) return;
    this.saving = true;
    try {
      const apiHost =
        (this.env.NEXT_PUBLIC_APP_URL as string) ?? "http://localhost:3456";
      const res = await fetch(`${apiHost}/api/retros/save`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Secret": (this.env.INTERNAL_API_SECRET as string) ?? "",
        },
        body: JSON.stringify({
          roomCode: this.name,
          createdBy: userId,
          state: this.state,
        }),
      });
      if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
      this.state = { ...this.state, saved: true };
      await this.persist();
      this.broadcastState();
    } catch (err) {
      console.error("[retro] Failed to save:", err);
      for (const conn of this.getConnections()) {
        const cs = conn.state as ConnectionState | undefined;
        if (cs?.participantId === this.state.facilitatorId) {
          conn.send(JSON.stringify({ type: "save_error" }));
        }
      }
    } finally {
      this.saving = false;
    }
  }

  // ── Helpers ──

  /**
   * Record the account a pass proves. The creator then reclaims facilitation
   * (e.g. from a new device), unless it was explicitly handed off, or one of
   * their own live connections already holds it (a second tab must not steal
   * from the first).
   */
  private async identify(
    conn: Connection,
    connState: ConnectionState,
    pass: unknown,
  ) {
    const userId = readRoomPass(
      this.env.INTERNAL_API_SECRET,
      "retro",
      this.name,
      pass,
    );
    if (!userId) return;
    conn.setState({ ...connState, userId } satisfies ConnectionState);

    if (
      userId === this.state.createdBy &&
      !this.state.facilitatorLocked &&
      this.state.facilitatorId !== connState.participantId &&
      !this.isCreatorConnectedAsFacilitator(conn.id)
    ) {
      this.state = {
        ...this.state,
        facilitatorId: connState.participantId,
        facilitatorAwaySince: null,
      };
      await this.persist();
      this.broadcastState();
    }

    // A facilitator who closed the retro signed out has now signed in, or is
    // trying again after a failed save.
    if (this.state.facilitatorId === connState.participantId) {
      await this.saveToHistory(userId);
    }
  }

  /** True when the facilitator is a live connection (other than `excludeId`) owned by the creator. */
  private isCreatorConnectedAsFacilitator(excludeId: string): boolean {
    for (const conn of this.getConnections()) {
      if (conn.id === excludeId) continue;
      const cs = conn.state as ConnectionState | undefined;
      if (
        cs?.participantId === this.state.facilitatorId &&
        cs.userId !== null &&
        cs.userId === this.state.createdBy
      ) {
        return true;
      }
    }
    return false;
  }

  private isParticipantConnected(participantId: string): boolean {
    for (const conn of this.getConnections()) {
      const cs = conn.state as ConnectionState | undefined;
      if (cs?.participantId === participantId) return true;
    }
    return false;
  }

  /** Rooms saved before public ids existed hold private keys. Swap every one. */
  private withPublicIds(saved: RetroState): RetroState {
    const toPublic = (id: string) => migrateId(id, this.salt);
    return {
      ...saved,
      facilitatorId: toPublic(saved.facilitatorId),
      participants: saved.participants.map((p) => ({ ...p, id: toPublic(p.id) })),
      cards: saved.cards.map((c) => ({ ...c, anonymousId: toPublic(c.anonymousId) })),
      votes: saved.votes.map((v) => ({ ...v, odiedId: toPublic(v.odiedId) })),
    };
  }

  /**
   * The state as one person may see it. A card's anonymousId and a vote's
   * odiedId both equal a participant ID, so only their owner receives them.
   * createdBy lets its holder take over as facilitator, so nobody receives it.
   * While voting is open, everyone still learns who has votes left, but not
   * where the votes went: the totals stay at 0 until the last vote is in.
   */
  private viewFor(viewerId: string | null): RetroState {
    const { phase, participants, votes, maxVotesPerPerson } = this.state;
    const voting = phase === "voting";
    const hideTotals =
      voting && !getVotingStatus(participants, votes, maxVotesPerPerson).allVoted;
    return {
      ...this.state,
      createdBy: null,
      cards: this.state.cards.map((c) =>
        c.anonymousId === viewerId ? c : { ...c, anonymousId: "" },
      ),
      votes: votes.map((v) => {
        if (v.odiedId === viewerId) return v;
        return voting ? { ...v, groupId: "" } : { ...v, odiedId: "" };
      }),
      groups: hideTotals
        ? this.state.groups.map((g) => ({ ...g, voteCount: 0 }))
        : this.state.groups,
    };
  }

  private broadcastState() {
    for (const conn of this.getConnections()) {
      const cs = conn.state as ConnectionState | undefined;
      conn.send(
        JSON.stringify({
          type: "update",
          state: this.viewFor(cs?.anonymousId ?? null),
        }),
      );
    }
  }

  /**
   * Tell each connection how many other people are typing. Never says who:
   * participant ids can be matched to names in the synced state, so every
   * entry is a placeholder. Still a list, because clients count its length.
   */
  private broadcastTyping() {
    for (const conn of this.getConnections()) {
      const participantId = (conn.state as ConnectionState | undefined)?.participantId;
      const others = [...this.typingParticipants].filter((id) => id !== participantId);
      conn.send(
        JSON.stringify({
          type: "typing_update",
          participantIds: others.map((_, i) => `someone-${i + 1}`),
        }),
      );
    }
  }

  private async persist() {
    await this.ctx.storage.put("state", this.state);
  }
}

