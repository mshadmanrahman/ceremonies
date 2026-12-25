import { NextResponse, after } from "next/server";
import { trackServerEvent } from "@/lib/analytics-server";
import { auth } from "@clerk/nextjs/server";
import { getDb } from "@/lib/db";
import { estimationSessions, estimationResults, teamMembers } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";

/**
 * POST /api/estimation/save
 *
 * Persists an estimation session to Neon Postgres.
 * Requires Clerk auth (userId becomes createdBy).
 * teamId is optional until Team CRUD is built.
 */
export async function POST(req: Request) {
  // Accept either a valid Clerk session (browser) or the internal PartyKit secret (server-to-server)
  const internalSecret = req.headers.get("X-Internal-Secret");
  const isInternalCall =
    internalSecret &&
    internalSecret === process.env.INTERNAL_API_SECRET;

  let userId: string | null = null;
  if (isInternalCall) {
    // Authenticated via PartyKit internal secret — createdBy comes from request body
    userId = null; // resolved below after parsing body
  } else {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) {
      return NextResponse.json(
        { error: "Sign in to save sessions" },
        { status: 401 }
      );
    }
    userId = clerkUserId;
  }

  const body = (await req.json()) as {
    roomCode: string;
    teamId?: string;
    createdBy?: string;
    participantCount: number;
    history: ReadonlyArray<{
      ticket: { ref: string; title: string };
      finalEstimate: string;
      participantCount: number;
      completedAt: number;
    }>;
  };

  if (isInternalCall) {
    // For server-to-server saves, createdBy can be a PartyKit participant ID
    // (prefixed with "partykit:") or a Clerk user ID
    userId = body.createdBy || `partykit:${body.roomCode}`;
  }

  // At this point userId is always non-null (both code paths above guard against it)
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Normalize empty string teamId to null (PartyKit sends "" when no team)
  let teamId = body.teamId || null;

  const db = getDb();

  // The team ID is in the room link, so it proves nothing. Someone outside the
  // team still keeps the session in their own history, just not in the team's.
  if (teamId && !isInternalCall) {
    const [membership] = await db
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .limit(1);
    if (!membership) teamId = null;
  }

  const [session] = await db
    .insert(estimationSessions)
    .values({
      teamId,
      roomCode: body.roomCode,
      createdBy: userId,
      closedAt: new Date(),
      participantCount: body.participantCount,
    })
    .returning();

  if (body.history.length > 0) {
    await db.insert(estimationResults).values(
      body.history.map((h) => ({
        sessionId: session.id,
        ticketRef: h.ticket.ref,
        ticketTitle: h.ticket.title,
        finalEstimate: h.finalEstimate,
        participantCount: h.participantCount,
        completedAt: new Date(h.completedAt),
      }))
    );
  }

  after(() =>
    trackServerEvent("ceremony_saved", {
      ceremony: "estimation",
      signed_in: !userId.startsWith("partykit:"),
      ticket_count: body.history.length,
      participant_count: body.participantCount,
    }),
  );

  return NextResponse.json({ sessionId: session.id });
}
