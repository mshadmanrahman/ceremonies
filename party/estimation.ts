import { Server, type Connection, type ConnectionContext } from "partyserver";
import {
  createInitialState,
  transition,
  type EstimationState,
  type EstimationEvent,
} from "../src/lib/state-machines/estimation";
import { claimSyncAnalytics, markExistingRoom } from "./analytics";
import { loadSalt, migrateId, publicIdFor } from "./identity";
import { readRoomPass } from "../src/lib/room-pass";

/**
 * PartyServer (Cloudflare Durable Object) server for estimation rooms.
 *
 * Each room is a Durable Object that holds the estimation state.
 * Clients send events, the server runs transition(), and broadcasts
 * the new state to all connected clients.
 *
 * The server is the single source of truth. Clients never compute
 * state locally in multiplayer mode.
 */

interface ConnectionState {
  participantId: string;
  participantName: string;
  userId: string | null; // Clerk userId proven by a room pass, null until then
}

export class EstimationServer extends Server<Env> {
  state: EstimationState = createInitialState("");
  private salt = "";

  async onStart() {
    this.salt = await loadSalt(this.ctx.storage);
    const saved = await this.ctx.storage.get<EstimationState>("state");
    if (saved) {
      this.state = this.withPublicIds(saved);
      await markExistingRoom(this.ctx.storage);
    }
  }

  async onConnect(conn: Connection, ctx: ConnectionContext) {
    const url = new URL(ctx.request.url);
    const name = url.searchParams.get("name") ?? "Anonymous";
    // The client's persisted key is private. The public id made from it is stable,
    // so a reconnect does not transfer facilitation to whoever happens to join
    // next. Never send privateKey to any client.
    const privateKey = url.searchParams.get("anonId") || crypto.randomUUID();
    const participantId = publicIdFor(privateKey, this.salt);

    conn.setState({
      participantId,
      participantName: name,
      userId: null, // an account only counts once IDENTIFY proves it
    } satisfies ConnectionState);

    const isFirstActiveConnection = [...this.getConnections()].length <= 1;

    // Add participant to state
    this.state = transition(this.state, {
      type: "PARTICIPANT_JOIN",
      participant: { id: participantId, name, joinedAt: Date.now() },
    });

    // Assign the facilitator when a room/session starts. After that,
    // facilitation only changes via an explicit TRANSFER_FACILITATION event.
    // In particular, do not promote a later joiner just because the facilitator
    // is briefly reconnecting.
    if (!this.state.facilitatorId) {
      this.state = { ...this.state, facilitatorId: participantId };
    }

    await this.persist();
    const analytics = await claimSyncAnalytics(this.ctx.storage, privateKey);

    // Send full state to the new connection
    conn.send(
      JSON.stringify({
        type: "sync",
        state: this.viewFor(participantId),
        you: participantId,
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

    // Signed-in account, proven by a pass from the site
    if (parsed.type === "IDENTIFY") {
      const connState = sender.state as ConnectionState | undefined;
      const userId = readRoomPass(
        this.env.INTERNAL_API_SECRET,
        "estimation",
        this.name,
        parsed.pass,
      );
      if (connState && userId) {
        sender.setState({ ...connState, userId } satisfies ConnectionState);
      }
      return;
    }

    // Handle save session (facilitator ends session, persist to DB)
    if (parsed.type === "SAVE_SESSION") {
      const connState = sender.state as ConnectionState | undefined;
      if (connState && this.state.facilitatorId === connState.participantId) {
        // The proven account, or a partykit-prefixed participant ID for guests.
        this.saveToDatabase({
          teamId: parsed.teamId ?? "",
          createdBy: connState.userId ?? `partykit:${connState.participantId}`,
        })
          .then(() => {
            this.broadcast(
              JSON.stringify({ type: "save_result", status: "saved" }),
            );
          })
          .catch((err) => {
            console.error("[estimation] Failed to save to DB:", err);
            this.broadcast(
              JSON.stringify({
                type: "save_result",
                status: "error",
                error: String(err),
              }),
            );
          });
      }
      return;
    }

    // Handle nudge separately (transient signal, not state machine event)
    if (parsed.type === "NUDGE") {
      const connState = sender.state as ConnectionState | undefined;
      this.broadcast(
        JSON.stringify({
          type: "nudge",
          from: connState?.participantName ?? "Someone",
        }),
      );
      return;
    }

    let event = parsed as EstimationEvent;

    // Inject sender's ID for vote events (prevent spoofing)
    const connState = sender.state as ConnectionState | undefined;
    if (event.type === "CAST_VOTE" && connState) {
      event = {
        ...event,
        odiedId: connState.participantId,
        odiedName: connState.participantName,
      };
    }

    // Inject facilitator ID for facilitator actions (prevent spoofing)
    if ("facilitatorId" in event && connState) {
      event = { ...event, facilitatorId: connState.participantId };
    }

    const nextState = transition(this.state, event);

    // Only broadcast if state actually changed
    if (nextState !== this.state) {
      this.state = nextState;
      await this.persist();
      this.broadcastState();
    }
  }

  async onClose(conn: Connection) {
    const connState = conn.state as ConnectionState | undefined;
    if (connState) {
      // A reconnect can briefly overlap the old socket. Because participantId is
      // now stable, only remove the participant when no other live socket for the
      // same participant remains.
      if (!this.isParticipantConnected(connState.participantId)) {
        this.state = transition(this.state, {
          type: "PARTICIPANT_LEAVE",
          participantId: connState.participantId,
        });
      }

      // Do not auto-transfer facilitation when the facilitator disconnects.
      // They can reclaim it on reconnect because participantId is stable; any
      // handoff should be a deliberate TRANSFER_FACILITATION action.
      await this.persist();
      this.broadcastState();
    }
  }

  async onRequest(req: Request): Promise<Response> {
    if (req.method === "GET") {
      return new Response(JSON.stringify(this.viewFor(null)), {
        headers: { "Content-Type": "application/json" },
      });
    }
    // POST /parties/main/:roomId — reset room
    if (req.method === "POST") {
      const body = (await req.json()) as { action?: string };
      if (body.action === "reset") {
        const secret = this.env.INTERNAL_API_SECRET;
        if (!secret || req.headers.get("X-Internal-Secret") !== secret) {
          return new Response("Unauthorized", { status: 401 });
        }
        this.state = createInitialState("");
        await this.persist();
        this.broadcastState();
        return new Response("OK");
      }
    }
    return new Response("Not found", { status: 404 });
  }

  private async saveToDatabase(data: Record<string, unknown>) {
    const apiHost =
      (this.env.NEXT_PUBLIC_APP_URL as string) ?? "http://localhost:3456";
    const secret = (this.env.INTERNAL_API_SECRET as string) ?? "";
    const res = await fetch(`${apiHost}/api/estimation/save`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Secret": secret,
      },
      body: JSON.stringify({
        roomCode: this.name,
        teamId: data.teamId ?? "",
        createdBy: data.createdBy ?? "",
        participantCount: this.state.participants.length,
        history: this.state.history,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Save failed (${res.status}): ${text}`);
    }
    const result = (await res.json()) as { sessionId?: string };
    console.log(
      `[estimation] Saved session ${result.sessionId} for room ${this.name}`,
    );
  }

  /** Rooms saved before public ids existed hold private keys. Swap every one. */
  private withPublicIds(saved: EstimationState): EstimationState {
    const toPublic = (id: string) => migrateId(id, this.salt);
    return {
      ...saved,
      facilitatorId: toPublic(saved.facilitatorId),
      participants: saved.participants.map((p) => ({ ...p, id: toPublic(p.id) })),
      votes: saved.votes.map((v) => ({ ...v, odiedId: toPublic(v.odiedId) })),
    };
  }

  private isParticipantConnected(participantId: string): boolean {
    for (const conn of this.getConnections()) {
      const cs = conn.state as ConnectionState | undefined;
      if (cs?.participantId === participantId) return true;
    }
    return false;
  }

  /**
   * The state as one person may see it. Until the reveal, everyone else's vote
   * only says "voted": the value is always "question", whatever they picked.
   */
  private viewFor(participantId: string | null): EstimationState {
    if (this.state.phase !== "voting") return this.state;
    return {
      ...this.state,
      votes: this.state.votes.map((v) =>
        v.odiedId === participantId ? v : { ...v, value: "question" },
      ),
    };
  }

  private broadcastState() {
    for (const conn of this.getConnections()) {
      const cs = conn.state as ConnectionState | undefined;
      conn.send(
        JSON.stringify({
          type: "update",
          state: this.viewFor(cs?.participantId ?? null),
        }),
      );
    }
  }

  private async persist() {
    await this.ctx.storage.put("state", this.state);
  }
}

