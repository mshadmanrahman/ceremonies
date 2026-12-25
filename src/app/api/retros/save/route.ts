import { NextResponse, after } from "next/server";
import { and, eq } from "drizzle-orm";
import { trackServerEvent } from "@/lib/analytics-server";
import { getDb } from "@/lib/db";
import {
  retros,
  retroCards,
  retroGroups,
  actionItems,
  teamMembers,
} from "@/lib/db/schema";
import { normalizeTitle, type RetroState } from "@/lib/state-machines/retro";

/**
 * POST /api/retros/save
 *
 * Called by the room server once a retro is closed and its facilitator has
 * proven their account. That account owns the saved retro; nobody else can save
 * it. Persisting it also enables The Haunting (loading previous action items).
 *
 * Authenticated via X-Internal-Secret header (server-to-server only).
 * Safe to call twice: a room is saved once.
 */
export async function POST(req: Request) {
  const internalSecret = req.headers.get("X-Internal-Secret");
  if (!internalSecret || internalSecret !== process.env.INTERNAL_API_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { roomCode, createdBy, state } = (await req.json()) as {
    roomCode: string;
    createdBy?: string | null;
    state: RetroState;
  };
  if (!createdBy) {
    return NextResponse.json(
      { error: "The facilitator must be signed in to save" },
      { status: 400 },
    );
  }

  const db = getDb();

  const [existing] = await db
    .select({ id: retros.id, createdBy: retros.createdBy })
    .from(retros)
    .where(eq(retros.roomCode, roomCode))
    .limit(1);
  if (existing) {
    // Retros closed by a signed-out facilitator used to be stored without an
    // owner. The room has now proven who the facilitator is, so it is theirs.
    if (existing.createdBy === "anonymous") {
      await db
        .update(retros)
        .set({ createdBy })
        .where(eq(retros.id, existing.id));
    }
    return NextResponse.json({ retroId: existing.id, alreadySaved: true });
  }

  // The team ID comes from the room link, so it proves nothing. A facilitator
  // from outside the team keeps the retro in their own history only.
  const [membership] = state.teamId
    ? await db
        .select({ teamId: teamMembers.teamId })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, state.teamId),
            eq(teamMembers.userId, createdBy),
          ),
        )
        .limit(1)
    : [];

  // IDs are made here so everything goes in as one batch: a save that fails
  // halfway leaves nothing behind, and trying again starts clean.
  const retroId = crypto.randomUUID();
  const groupIds = new Map(state.groups.map((g) => [g.id, crypto.randomUUID()]));
  // Groups hold card IDs; cards do not carry their group.
  const cardGroupIds = new Map(
    state.groups.flatMap((g) =>
      (g.cardIds ?? []).map((cardId) => [cardId, groupIds.get(g.id)!] as const),
    ),
  );
  const ranked = state.rankedGroupIds ?? [];

  await db.batch([
    db.insert(retros).values({
      id: retroId,
      teamId: membership?.teamId ?? null,
      roomCode,
      title: normalizeTitle(state.title),
      status: "closed",
      createdBy,
      closedAt: new Date(),
      cardCount: state.cards.length,
      groupCount: state.groups.length,
      actionCount: state.actionItems.length,
    }),
    ...(state.groups.length > 0
      ? [
          db.insert(retroGroups).values(
            state.groups.map((group, i) => ({
              id: groupIds.get(group.id),
              retroId,
              label: group.label,
              voteCount: group.voteCount,
              rank: ranked.indexOf(group.id) + 1 || i + 1,
            })),
          ),
        ]
      : []),
    ...(state.cards.length > 0
      ? [
          db.insert(retroCards).values(
            state.cards.map((card) => ({
              retroId,
              category: card.category as "happy" | "sad" | "confused",
              text: card.text,
              anonymousId: card.anonymousId,
              groupId: cardGroupIds.get(card.id) ?? null,
            })),
          ),
        ]
      : []),
    ...(state.actionItems.length > 0
      ? [
          db.insert(actionItems).values(
            state.actionItems.map((item) => ({
              retroId,
              groupId: (item.groupId && groupIds.get(item.groupId)) || null,
              text: item.text,
              assignees: item.assignees as string[],
              done: false,
            })),
          ),
        ]
      : []),
  ]);

  after(() =>
    trackServerEvent("ceremony_saved", {
      ceremony: "retro",
      signed_in: true,
      card_count: state.cards.length,
      action_count: state.actionItems.length,
    }),
  );

  return NextResponse.json({ retroId });
}
