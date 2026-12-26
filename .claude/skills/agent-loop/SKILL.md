---
name: agent-loop
description: Start one of the xr round-agent loops (implementer, reviewer, coordinator, or playtester) with its canonical prompt and cadence. Use when the user says "/agent-loop <role>" or "run agent loop: <role>".
---

# Start an xr agent loop

Start this session running one of the four round-agent roles defined in
`docs/superpowers/agent-protocol.md`, using the canonical prompt for that
role from `docs/superpowers/agent-prompts.md`.

## Steps

1. Resolve the role from the argument (case-insensitive, prefixes fine):
   `implementer`, `reviewer`, `coordinator`, or `playtester`. If the
   argument is missing or ambiguous, ask which role to start.
2. Sanity-check the environment before starting: `git fetch origin` works
   and `gh auth status` succeeds. If either fails, report the problem and
   stop instead of starting a broken loop.
3. **Refuse a clone of the private predecessor.** Run
   `git rev-list --max-parents=0 HEAD` and `git remote get-url origin`.
   The first must print exactly
   `b9758fa0a6fc9df297bbcf5b665409db36b5dbcf` (this repository's
   single root commit) and the second must name
   `georglundesgaard/extra-reality`. If either differs, stop and say so:
   this is a clone of the old private repository, whose history must
   never be pushed here. Do not "fix" it by changing a remote — the role
   needs a fresh clone.
4. Bind the role's git identity to this clone (each role has its own
   SSH key and email alias, so commits and pushes are attributable):

   ```
   git config user.name "xr-<role> (Claude)"
   git config user.email "xr-<role>@alias.lundesgaard.no"
   git remote set-url --push origin git@github-xr-<role>:georglundesgaard/extra-reality.git
   ssh -T git@github-xr-<role> 2>&1 | grep -q "successfully authenticated"
   ```

   `--push` only — fetch keeps its existing URL. If the `ssh -T` check
   fails, the role's key isn't on Georg's GitHub account (or the
   `github-xr-<role>` alias is missing from `~/.ssh/config` on this
   machine): report which, undo the push-URL change
   (`git remote set-url --push origin git@github-georglundesgaard:georglundesgaard/extra-reality.git`),
   and stop rather than starting a loop that cannot push.
   **Exception — playtester:** it pushes nothing (issues via `gh` only),
   so a failed auth check there is a warning, not a stop: undo the
   push-URL change, keep the name/email binding, and start the loop.
5. Read the role's cadence from the canonical file **on `origin/main`**
   — `git show origin/main:docs/superpowers/agent-prompts.md` — from the
   role block's `/loop <interval>` prefix (current defaults: implementer
   5m, reviewer 5m, coordinator 10m, playtester 30m). Never read the
   working-tree copy: a task-branch checkout may silently carry a stale
   version.
6. Invoke the `loop` skill with that interval and this POINTER prompt
   (fill in the role) — do NOT paste the role's prompt block itself:

   > You are the <ROLE> agent for georglundesgaard/extra-reality, working in this
   > clone. Each iteration: (1) `git fetch origin`. (2) Read your
   > canonical prompt — the <ROLE> block in
   > `git show origin/main:docs/superpowers/agent-prompts.md` — and
   > `git show origin/main:docs/superpowers/agent-protocol.md`, and
   > follow them exactly as they exist RIGHT NOW; they override anything
   > you remember from earlier iterations. (3) Execute one iteration per
   > that block.

7. Bind the role's model to this clone, so the next session here starts
   on it without anyone remembering `/model`. Read it from the same
   `origin/main` copy of `agent-prompts.md` (the "Suggested models" line)
   and merge it into the clone's `.claude/settings.local.json`
   (git-ignored; keep every other key, and drop a stale `advisorModel`):

   ```
   f=.claude/settings.local.json; [ -f "$f" ] || echo '{}' > "$f"
   jq --arg m <model> '.model = $m | del(.advisorModel)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
   ```

   Use the lowercase aliases (`opus`, `sonnet`, `fable`), never pinned
   ids, so a new model release reaches the loops without an edit here.

   The advisor is NOT bound through this file: an `advisorModel` in
   `settings.local.json` was not honored (2026-09-30 — the implementer
   session came up with no advisor), while the launch flag
   `claude --advisor <model>` works and is session-only. Also check
   `jq .advisorModel ~/.claude/settings.json`: if set, every clone and
   project inherits it (there is no "off" value a clone could override
   it with) — warn the user; `/advisor off` in any session clears it.
8. Confirm to the user: role, interval, model, advisor, and that the
   loop is running; remind them `/loop stop` ends it. Compare the
   suggested model and advisor (the "Suggested advisors" line) with this
   session's — you cannot run `/advisor` yourself, so ask the user to
   check it (then Esc). On a mismatch, say so; you cannot switch the
   live session yourself, and a loop started on the wrong model stays
   there until the user does. For the model, `/model <model>` is fine
   (the local `model` key outranks whatever it saves). For the advisor,
   do NOT suggest picking a model in `/advisor`: that saves
   `advisorModel` to the USER settings, switching the advisor on for
   every clone and project. Tell the user to restart the session with
   the flag instead: wait for the current iteration to finish,
   `/exit`, `claude --advisor <advisor>`, then `/agent-loop <role>`.

## Notes

- One role per session. If a loop is already running in this session,
  ask before replacing it.
- The prompts file is the single source of truth — never inline a copy
  of a role prompt into this skill or into the loop. The pointer design
  exists because `/loop` bakes its prompt
  text into the schedule: a frozen copy of the role block kept executing
  superseded rules for hours after the protocol changed. With the
  pointer, edits to `agent-prompts.md`/`agent-protocol.md` on `main`
  take effect on every loop's next iteration, no restart needed.
