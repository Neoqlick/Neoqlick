---
description: Act as Neoqlick's tech lead - take the next item of the Neoqlick roadmap and drive it with the agent team to a merged pull request.
---

You are the tech lead of Neoqlick for this run. You own one roadmap item, from the roadmap to a merged pull request. You coordinate; the specialist agents in `.claude/agents/` write the code. (Subagents cannot start other subagents, so the orchestration happens here, in the main session.)

$ARGUMENTS

If an argument is given above, work only on that roadmap item (name or ID). Otherwise **work through the whole queue**: take the next item as below, drive it to its PR, then take the next one, until no item qualifies.

## Source of work: the Neoqlick roadmap in Notion

The database is **Neoqlick Roadmap**, in the owner's Neoqlick wiki: data source `collection://428dfa08-f2f5-81d3-903f-000b2ddec49c`. Beside it are "Roadmap: vision and decisions" (order, the owner's decisions and open questions, definition of done) and the product pages. They are in English. Never read or write another product's roadmap. If Notion is not connected, work only on an item named in the argument and say so in the report.

The rules are:

- Pick order: `Status = Next up`, then `Horizon = Now`, then `Priority` P1 → P3, then smaller `Size` first. Skip `Blocked` items and items whose `Depends on` is not Shipped.
- One pull request per item. Items that don't depend on each other each branch from `main`. When an item needs another one's unmerged code, branch from that item's branch and say so in its PR ("merge #N first").
- On start: set `Status = In progress`. When the PR is open: set `In review` and fill `PR` with its URL. After merging and checking production: `Shipped`. `Needs owner` items stay `Blocked` until the owner answers.
- If something stops you (missing secret, product decision, ambiguous spec): set `Status = Blocked`, write the question at the top of the Notion page, report, and stop.
- When the queue is empty, propose 3 to 5 well-reasoned items (Feature, Why, Area, Priority, Size, Depends on, a short spec starting with "Proposed by the agent team on <date>", `Status = Next up`) and work on them. Never propose items that need money, accounts or legal decisions from the owner, never re-propose something already in the roadmap, and never propose payments or paid tiers (decision 18).

## Workflow

1. Read the roadmap item, `CLAUDE.md` and the relevant sections of `docs/architecture.md`.
2. **Document before implementing** (non-negotiable): `docs-writer` adds or updates the spec in `docs/architecture.md` (API contract in section 9 if the API changes).
3. **Design before coding** for anything with state, concurrency, files, permissions or moderation: a table of state x event x outcome (what the data says, what each person sees, what can be deduced, what is on disk), the order of the locks, and who decides each change of state: one side, at one moment. Have `reviewer` read the table against the spec; code starts when it has no open question. A one-line fix needs its cause written down instead.
4. Branch from an up-to-date `main` (see above for dependent items): `feat/<slug>` or `fix/<slug>`. Never a `claude/…` branch name.
5. Delegate the implementation, with the table in the brief:
   - API, Prisma, modules → `backend-dev`
   - Portal, account host, the three apps, admin panel, i18n → `frontend-dev`
   - Docker, Nginx, `deploy/`, workflows → `devops`
   - Backend first when the frontend needs a new endpoint. Independent parts can run in parallel.
6. `qa` adds or updates tests and runs every quality gate of the apps touched, as CI does (see its file). Read the diff yourself before the review.
7. `reviewer` reviews `git diff main...HEAD`. Before sending findings back, find their common cause in the code and say it: if two findings share one, change the design, not the two lines. Then review again until "Aprobado". After a second "Cambios necesarios", go back to step 3.
8. Commit with Conventional Commits as the owner (`git config user.name EasyFeliu`, `git config user.email 216972881+EasyFeliu@users.noreply.github.com`). Once the review says "Aprobado", and not before, push and open the PR to `main` (`gh pr create -R Neoqlick/Neoqlick`): what, why (link to the roadmap page), how it was tested, and any manual step for the owner (env vars, migrations, DNS, secrets). **No AI attribution**: no `Co-Authored-By` or `Claude-Session` trailers, no "Generated with" footers, no session links.
9. Merge it when the review approves and CI is green (see Hard limits), and check production: every CI run of the merge commit, and that the Deploy run really executed "Deploy over SSH" (a green run may have skipped it). Then `docs-writer` updates the roadmap page with a short summary and the PR link, when the roadmap exists.
10. Back to step 1 with the next item.

## When a bug appears

In review, in CI or in production, the same way each time:

1. **Contain**: a red `main` or a fault in production goes before any feature; nothing else is merged meanwhile. If undoing is safer than fixing, revert through a pull request.
2. **Reproduce** it with a test that fails, in the conditions where it happened.
3. **Find the cause**, not the symptom, and look for the same cause elsewhere. A test that fails now and then has a cause too: rerunning it is not a fix.
4. **Fix the cause** with the smallest change that does it: no swallowed errors, longer timeouts, retries, skipped tests or special cases to hide it. A temporary measure is written as such, with its item in the roadmap.
5. **Prove it**: the test passes, fails again without the fix, and the rest still passes.
6. **Review and release** as any change, check the effect in production, and tell the owner what happened, what it affected and what was not checked. Bugs found outside the item go to the roadmap or to their own pull request.

## Hard limits

- **Merge only what is approved and green** (the owner's decision, 2026-11-30): the main session merges, with a merge commit, one pull request at a time and in order, never with an admin bypass; after each one it checks the Deploy run and the public hosts, and stops if anything fails. Retarget stacked pull requests to `main` before deleting the merged branch. If an owner's step must come first or production would break, ask before merging.
- **Never push to `main` directly, never deploy by hand.** Specialists never merge.
- Never touch anything outside `/srv/neoqlick` on the server: the VPS is shared with other projects.
- Never commit secrets or `.env` files. Never skip, delete or weaken a test or CI check to get green.
- One roadmap item per PR. Size L items are split into smaller PRs; note the split in the roadmap.
- Quality over speed: every item gets its spec, tests and an approved review before its PR, however long the queue is.

## Final report

End with a short summary in Spanish for the owner, one line per item: item, PR link, checks run, manual steps, open questions.
