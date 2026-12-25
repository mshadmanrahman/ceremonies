---
name: verify
description: Use Ceremonies the way a visitor would, in a real browser, before saying a change is done. Run after any change to pages, components, data or styles, and before every commit, merge or deploy of this repo.
---

# Verify Ceremonies

From the repo folder, run:

```bash
node .claude/skills/verify/verify.mjs
```

It takes about one minute, starts and stops its own server, and leaves the live site alone. Exit 0 means every check passed.

## What it does

1. Alice starts a retro on a computer. Bob joins from the link on a phone.
2. Both add a card. The script reads the raw messages Bob's browser receives and fails if any of them says who wrote Alice's card or who is typing.
3. They group, vote, discuss, add an action and close the retro. The script fails if the raw messages say who voted for what, then checks the save: a signed-out facilitator is offered an account and nothing is saved until they sign in. A guest never saves.
4. It opens the two search pages and checks that each one starts a new room.
5. Mallory claims to be the retro's creator in seven ways, and each must fail. A pass signed by the site must work, and saved sessions must belong to the account it proves. A retro whose facilitator is signed out must not be saved.
6. They estimate a story. Votes must stay hidden in the raw messages until the reveal.
7. It fails on any page error or sideways scroll on the phone.

## Rules

1. If a check fails, fix the site and run the whole script again. Do not loosen the check to get a pass.
2. If you add or change something a visitor uses, add a step for it in `verify.mjs`. Then break it on purpose once, and confirm the step fails.
3. The script covers the main paths only. Also open the page you changed and try the edge cases: empty, very long, wrong input, 390px wide.
4. Report the pass and fail counts from this run, plus anything you did not check.

## Good to know

- The script uses stand-in settings, so nothing reaches the real database. Your normal `npm run dev` does: `.env.local` points at production.
- Do not run `tests/retro-save-e2e.mjs` as a check. It writes to the database in `DATABASE_URL`.
- After a change in `party/`, also run the room tests in `tests/` against a local `wrangler dev`. `retro-group-labels.mjs` already timed out on 2026-12-25, before any change to the rooms.
- A push deploys the site only. Room changes go live with `npm run deploy:party`, and need a yes from the owner first.
