/**
 * Retro Facilitator Promotion Test
 *
 * Verifies that a participant whose Clerk userId matches state.createdBy
 * reclaims facilitator on join, even if another participant joined first.
 *
 * Scenarios tested:
 *   1. The creator starts the retro on one device and leaves. Guest A joins and
 *      does not become facilitator, even when A claims the creator's userId.
 *   2. The creator returns on another device as B, with a signed pass.
 *      Facilitator should transfer to B.
 *   3. B (creator) disconnects. Facilitator should STAY as B's participantId,
 *      NOT fall back to A. The role is sticky to the creator.
 *   4. B reconnects. Facilitator should transfer to B2's new participantId
 *      (creator reclaims on join, no double-assignment).
 *
 * Usage: node tests/retro-facilitator-promotion.mjs [host] [roomId]
 *
 * Requires the "ws" npm package and a running room server with the same
 * INTERNAL_API_SECRET as this script (default "verify").
 */

import WebSocket from "ws";
import { createRoomPass } from "../src/lib/room-pass.ts";

const HOST = process.argv[2] || "127.0.0.1:1999";
const ROOM_ID = process.argv[3] || `fac-promo-${Date.now().toString(36)}`;
const SECRET = process.env.INTERNAL_API_SECRET || "verify";
const CREATOR_USER_ID = "creator-clerk-id-test";

const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Connect a participant to the room.
 * Returns { ws, id, stateAfterSync } where id is the server-assigned participantId.
 * @param {string} name Display name
 * @param {string|null} userId Clerk userId to prove with a pass (null for anonymous)
 */
function connect(name, userId = null) {
  return new Promise((resolve, reject) => {
    const qs = new URLSearchParams({ name });
    const url = `ws://${HOST}/parties/retro/${ROOM_ID}?${qs.toString()}`;
    const ws = new WebSocket(url);

    let resolved = false;
    // Keep a reference to the latest broadcast state for assertions after sync
    let latestState = null;

    ws.on("message", (raw) => {
      const data = JSON.parse(raw.toString());
      if (data.type === "sync") {
        latestState = data.state;
        if (!resolved) {
          resolved = true;
          if (userId) {
            const pass = createRoomPass(SECRET, "retro", ROOM_ID, userId);
            ws.send(JSON.stringify({ type: "IDENTIFY", pass }));
          }
          resolve({ ws, id: data.you, getState: () => latestState });
        }
      } else if (data.type === "update") {
        latestState = data.state;
      }
    });

    ws.on("error", (err) => {
      if (!resolved) reject(err);
    });

    setTimeout(() => {
      if (!resolved) reject(new Error(`Connection timeout for "${name}"`));
    }, 5000);
  });
}

function close(participant) {
  return new Promise((resolve) => {
    participant.ws.on("close", resolve);
    participant.ws.close();
  });
}

/** Waits until the room's facilitatorId matches expected, polling until timeout. */
function waitForFacilitator(getState, expectedId, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      const state = getState();
      if (state?.facilitatorId === expectedId) return resolve();
      if (Date.now() > deadline) {
        return reject(
          new Error(
            `Timeout: expected facilitatorId "${expectedId}", got "${state?.facilitatorId}"`
          )
        );
      }
      setTimeout(check, 100);
    };
    check();
  });
}

// Simple assertion helper
let failures = 0;
function assert(condition, msg) {
  if (condition) {
    log(`PASS: ${msg}`);
  } else {
    log(`FAIL: ${msg}`);
    failures++;
  }
}

async function run() {
  log(`Room: ${ROOM_ID}`);
  log(`Creator userId: ${CREATOR_USER_ID}`);

  // ── Step 1: The creator starts the retro and leaves, then guest A joins ──
  const first = await connect("Bob (first device)", CREATOR_USER_ID);
  first.ws.send(JSON.stringify({ type: "START_RETRO", facilitatorId: first.id }));
  await sleep(300);
  await close(first);

  log("Connecting participant A (no pass)...");
  const a = await connect("Alice");
  a.ws.send(JSON.stringify({ type: "IDENTIFY", pass: CREATOR_USER_ID }));
  a.ws.send(JSON.stringify({ type: "START_RETRO", facilitatorId: a.id, createdBy: CREATOR_USER_ID }));
  await sleep(300);
  log(`  A joined, id=${a.id}, facilitatorId=${a.getState().facilitatorId}`);
  assert(
    a.getState().facilitatorId === first.id,
    "A (guest) does not become facilitator by claiming the creator's userId"
  );

  // ── Step 2: Creator B joins on another device ──
  log("Connecting participant B (creator pass)...");
  const b = await connect("Bob (Creator)", CREATOR_USER_ID);
  log(`  B joined, id=${b.id}`);

  // Wait for A's state to update via broadcast
  await waitForFacilitator(a.getState, b.id);

  await waitForFacilitator(b.getState, b.id);
  assert(
    b.getState().facilitatorId === b.id,
    "B (creator) becomes facilitator on join, displacing A"
  );
  assert(
    a.getState().facilitatorId === b.id,
    "A's broadcast state also shows B as facilitator"
  );

  // ── Step 3: B (creator) disconnects. Facilitator role is sticky to the creator. ──
  // The facilitatorId should STAY pointing to B's (now-disconnected) participantId.
  // It must NOT fall back to A. Reclaim-on-join will restore it when B reconnects.
  log("Disconnecting B (creator)...");
  const bParticipantId = b.id; // capture before close
  await close(b);
  await sleep(500); // let onClose propagate and broadcast

  assert(
    a.getState().facilitatorId === bParticipantId,
    "After B (creator) disconnects, facilitatorId stays as B's participantId (not reassigned to A)"
  );
  assert(
    a.getState().facilitatorId !== a.id,
    "facilitatorId is NOT A's id after B (creator) disconnects"
  );

  // ── Step 4: B reconnects. Reclaims facilitator via reclaim-on-join. ──
  log("Reconnecting B (creator)...");
  const b2 = await connect("Bob (Creator)", CREATOR_USER_ID);
  log(`  B2 joined, id=${b2.id}`);

  // B2 gets a new participantId on reconnect. The reclaim logic in identify()
  // should promote B2 to facilitator because their userId matches state.createdBy.
  await waitForFacilitator(a.getState, b2.id);

  await waitForFacilitator(b2.getState, b2.id);
  assert(
    b2.getState().facilitatorId === b2.id,
    "B (creator) reclaims facilitator on reconnect (no double-assignment)"
  );
  assert(
    a.getState().facilitatorId === b2.id,
    "A's broadcast state shows B2 as facilitator after reconnect"
  );

  // ── Summary ──
  log("=".repeat(50));
  log(`FACILITATOR PROMOTION TEST COMPLETE`);
  log("=".repeat(50));
  if (failures === 0) {
    log("ALL CHECKS PASSED");
  } else {
    log(`${failures} CHECK(S) FAILED`);
  }

  // Cleanup
  try { a.ws.close(); } catch {}
  try { b2.ws.close(); } catch {}

  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
