import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { createRoomPass } from "@/lib/room-pass";

/**
 * GET /api/room-pass?party=retro&room=xxx
 *
 * Gives a signed-in browser a pass that proves its account to one live room.
 * The account comes from the session, never from the request.
 */
export async function GET(req: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const party = searchParams.get("party");
  const room = searchParams.get("room");
  if ((party !== "retro" && party !== "estimation") || !room) {
    return NextResponse.json({ error: "party and room required" }, { status: 400 });
  }

  const pass = createRoomPass(process.env.INTERNAL_API_SECRET, party, room, userId);
  return NextResponse.json({ pass }, { headers: { "Cache-Control": "no-store" } });
}
