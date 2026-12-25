# Ceremonies

Free retro and planning poker rooms. Stack: Next.js 16, Clerk, Neon Postgres, live rooms on Cloudflare Workers (`party/`). Live: https://ceremonies.dev

- `PRODUCT.md` holds the outcome this app works toward and what it must never do.
- `SECURITY.md` holds who may see and change what. Read it before touching `party/`, `src/app/api/`, sign-in or the database.

## Verify

Before you say a change is done, and before every commit, merge or deploy, run the verify skill in `.claude/skills/verify/SKILL.md`:

```
node .claude/skills/verify/verify.mjs
```

It uses the site the way a visitor would, in a real browser. If a check fails, fix the site, not the check.

## Commands

```
npm run dev:next   # site only
npm run build      # must pass before push
npm run lint       # eslint, zero errors
```

A push to main deploys the site only. Rooms deploy separately with `npm run deploy:party`, and the owner must say yes first.
