---
created: 2026-12-25
type: reference
status: in-progress
tags: [security, privacy, ceremonies]
---

# Security

These are the rules every change to Ceremonies must keep. If the code breaks one, that is a bug.

## Report a problem

Open a GitHub issue that says you found a security problem and asks for a private contact. Leave the details out of the issue.

## What we protect

1. **Who wrote a card and who voted for it.** This matters most. People stop being honest in a retro the day they doubt it.
2. **Estimates before the reveal.**
3. **A team's saved retros, estimates and action items.**
4. **Jira tokens.**

## Who may do what

| Person | May |
|---|---|
| Anyone with a room link | Join that room and take part, without an account |
| Signed-in user | Create teams, and save or claim estimates |
| Team member | Read that team's history and its last retro's action items |
| Facilitator | Move the room through its phases, and save the retro once signed in |
| The room server | Send a finished session to be saved, using `INTERNAL_API_SECRET` |

A room link works like a key: whoever has it can come in.

## Rules for code

1. Hide private data on the server. Hiding it on the screen is not enough, because the browser still receives it.
2. Room state leaves the server only through `viewFor` in `party/`. Never send the raw state.
3. The key a browser joins a room with is private. Other people only ever get the public id made from it (`party/identity.ts`), and that id must never work as a key. An account id only counts after the site has signed for it (`src/lib/room-pass.ts`). Never read one from a link or a message.
4. Every address in `src/app/api/` that reads or changes a team's data checks sign-in first, then team membership. Never trust a team ID because the browser sent it.
5. Only the facilitator saves a retro, and only into an account the site has signed for. It joins a team's history only if that account is on the team.
6. Server-to-server calls check `X-Internal-Secret`, and refuse when the secret is not set.
7. Jira tokens are encrypted before they are stored, and never reach the browser.
8. Secrets live in environment variables. Never put one in code, a log, an issue or a test.
9. Never test against the live database.

## What is fine

Rooms are public by link on purpose. Do not add sign-in to joining a room, and do not hide names in the participant list.

## Before a change here ships

Run the verify skill. It reads the raw messages a second person's browser receives, not only what the page shows. If you add private data, add a check that fails when it leaks.
