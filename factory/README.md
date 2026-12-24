---
created: 2026-12-24
type: reference
status: in-progress
tags: [factory, pr-gate]
---

# Factory

Since 2026-12-24 the daily Claude job merges its own pull request when every check is green, confirms the change on the live site and closes the issue. It pings Shadman only when something needs him. A red or missing check is never merged. Pull requests from anyone else still wait for Shadman.

## The loop

1. Shadman, or an agent posting from his account, opens an issue labeled `factory:bug` or `factory:growth`.
2. A daily Claude job runs `node factory/pickup.mjs --apply` and works on the one issue it returns, or stops. Issues from any other account are ignored.
3. Claude opens one PR from a `factory/` branch that says `Fixes #N`. If the advice is wrong, it comments why and adds `factory:needs-shadman` instead.
4. `pr-gate.yml` runs lint and both type checks. Vercel builds the preview.
5. If both are green, the job merges the PR and checks the live site.

A `factory:growth` issue starts with two lines:

```text
Page: /join
Change: page-content
```

`Change` is `search-title` or `page-content`. This repo is public, so traffic numbers, user data and error details that identify a person stay out of issues and pull requests.

## Off limits

The gate fails a `factory/` branch that touches sign-in, billing, the API, the database, the live-room server, workflows or this folder. Those changes need a person.

## Not covered

The live-room tests in `tests/` need running servers, so the gate does not run them.
