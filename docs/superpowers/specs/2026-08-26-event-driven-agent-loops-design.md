# Extra Reality — Event-Driven Agent Loops Design Spec

*2026-08-26 — from the /insights review; direction approved by Georg,
detailed decisions below marked where they remain his.*

## Motivation

The three role loops (implementer / reviewer / coordinator) poll GitHub
on 5/5/10-minute intervals from interactive sessions in local clones.
Two costs: **latency** (a fresh PR waits up to a full reviewer interval
for its verdict; a ruling waits for the next coordinator tick) and
**waste** (the insights data counted ~150 no-op polls; the 2026-08-26
cheap-check-first prompt change shrank each no-op but did not remove the
tick). Polling also ties the fleet to Georg's machine being awake.

Target: the loops sleep at zero cost and wake on the GitHub event that
creates their work — PR opened → reviewer; verdict labeled → implementer
(rework) or coordinator (merge); issue released from `draft`/`needs-human`
→ implementer. Merge latency drops from "next tick" to "seconds after
the event".

## Approaches considered

| | Approach | Verdict |
|---|---|---|
| A | **GitHub Actions workflows invoking Claude Code headlessly** on `issues`, `pull_request`, and `issue_comment` events | **Recommended target** — fully serverless, machine-off, native concurrency groups and event payloads |
| B | Local daemon + webhook receiver waking the existing sessions | Keeps warm local context, but requires an exposed endpoint and the machine on — inherits polling's worst constraint |
| C | Status quo with cheap idle ticks (shipped 2026-08-26) | The mitigation already in place; remains the fallback and the local-dev mode |

## Design (approach A)

### Event → role mapping

| Workflow | Triggers | Invokes |
|---|---|---|
| `agent-reviewer.yml` | `pull_request: opened, synchronize` (task-titled PRs); `issue_comment: created` matching "Ready for re-review" | One reviewer iteration scoped to that PR |
| `agent-implementer.yml` | `issues: opened, milestoned, unlabeled` (when the unlabeled label is `draft` or `needs-human`); `pull_request: labeled` (when `changes-requested`) | One implementer iteration; the scoped issue/PR is a hint, the protocol's pick rule still decides |
| `agent-coordinator.yml` | `pull_request: labeled` (`approved`), `unlabeled` (`needs-human`), `closed` (merged — stack continuation, branch cleanup, epic checkboxes) | One coordinator iteration |
| `agent-reconcile.yml` | `schedule:` nightly | One iteration of each role in sequence — the sweep for missed/re-delivered events |

Each iteration is the same pointer prompt the local loops use: re-read
the role block and protocol from `origin/main`, act once, stop. The
canon stays in `agent-prompts.md`/`agent-protocol.md`; the workflows
carry no protocol text of their own.

### Correctness properties

- **Concurrency groups** per subject
  (`group: agent-<role>-${{ github.event.pull_request.number || github.event.issue.number }}`,
  `cancel-in-progress: false`) so two runs never work the same PR/issue;
  the multi-implementer claim protocol (2026-08-26) already covers
  cross-runner races beyond that.
- **Idempotency**: every iteration re-derives state from GitHub before
  acting (the loops already work this way); a re-delivered webhook finds
  the work done and no-ops.
- **Gates run where the agent runs**: `ubuntu-latest` has Docker, so the
  Testcontainers server/sim gates and the client gate work unchanged.
  Expect 5–10 min runs for server-touching tasks; that is still faster
  than a polling interval end-to-end.
- **Structured logging**: each run's summary states the event, the role,
  and whether it did real work or no-oped — the Actions run list becomes
  the fleet's journal.

### Auth & identity (decisions for Georg, flagged)

1. **Model access**: `ANTHROPIC_API_KEY` (or Claude Code OAuth token) as
   an Actions secret. This moves agent inference from Georg's
   subscription session to API billing — cost profile changes; needs an
   explicit go.
2. **GitHub identity**: runs authenticate with a PAT (or GitHub App) so
   comments/labels/pushes work. Today every agent writes as
   `georglundesgaard`; a **separate bot account** would make claims and
   verdicts attributable and lets `needs-human` semantics distinguish
   human from agent by author, at the cost of managing a second account.
   Either works with the protocol as written (verdicts are comments, so
   same-account self-approval is already avoided).
3. **Push path**: Actions pushes over HTTPS with the token — the
   `git@github-georglundesgaard:` SSH-alias convention becomes
   local-only. CLAUDE.md's conventions get a one-line amendment when
   this ships.
4. **Runner budget**: implementer runs are long (a full TDD task);
   Actions minutes or a self-hosted runner — Georg's call.

### Migration (phased, reversible)

1. **Phase 1 — reviewer only.** Highest value (verdict latency), most
   bounded scope (one PR per event). Local reviewer loop keeps running;
   double coverage is harmless (second run finds a verdict at head and
   no-ops). Measure a week.
2. **Phase 2 — coordinator**, same pattern.
3. **Phase 3 — implementer**, once 1–2 are boring. This is the long-run
   / high-cost one, and the one that most benefits from the claim
   protocol.
4. **Phase 4 — retire the local loops** to on-demand use (`/agent-loop`
   stays for development, incidents, and offline work); the nightly
   reconcile sweep replaces them as the safety net.

## Out of scope

Cross-repo fan-out; event-driven dashboards (the dashboard already
polls cheaply); replacing Georg's controls (labels and direct merges
work identically — events fire on his actions like anyone's); the
parallel-dispatcher and mutation-hardening ideas (tracked separately,
the latter as #172).

## Open questions before a plan exists

The four flagged auth/identity items above, plus: does the implementer
run in Actions get a full clone with worktree isolation per task
(cheap, stateless) or a cached checkout (faster, riskier)? No plan or
issues until Georg answers these — this spec is the brainstorm-to-spec
step only.
