/**
 * Hand-built GitHub payload fixtures, trimmed to the fields the derivation actually reads.
 * Shapes mirror the REST API (issues, pulls, issue comments) so the pure functions can be
 * exercised without a token or a network.
 */

export const HEAD_SHA_APPROVED = "887da79f1c2b3a4d5e6f708192a3b4c5d6e7f809";
export const HEAD_SHA_STALE = "aaaabbbbccccddddeeeeffff0000111122223333";
export const HEAD_SHA_UNREVIEWED = "1234567890abcdef1234567890abcdef12345678";

export const MILESTONE_R3 = { title: "Post-MVP hardening round 3", number: 3, state: "open" };
export const MILESTONE_R2 = { title: "MVP feedback round 2", number: 2, state: "open" };
/** A finished round: its issues must not clutter the live view. */
export const MILESTONE_DONE = { title: "Epic 1: MVP", number: 1, state: "closed" };

const label = (name) => ({ name });

export function issue(number, title, labels, extra = {}) {
  return {
    number,
    title,
    state: "open",
    labels: labels.map(label),
    milestone: MILESTONE_R3,
    body: "",
    updated_at: "2026-08-21T12:00:00Z",
    pull_request: undefined,
    ...extra,
  };
}

export function pull(number, title, labels, extra = {}) {
  return {
    number,
    title,
    state: "open",
    labels: labels.map(label),
    user: { login: "georglundesgaard" },
    base: { ref: "main" },
    head: { sha: HEAD_SHA_UNREVIEWED },
    updated_at: "2026-08-21T12:00:00Z",
    ...extra,
  };
}

export function comment(body, extra = {}) {
  return {
    body,
    user: { login: "georglundesgaard" },
    created_at: "2026-08-21T12:00:00Z",
    ...extra,
  };
}

export const approveComment = (shaPrefix, at = "2026-08-21T12:00:00Z") =>
  comment(`## Review — Task 2: Something (${shaPrefix})\n\n**Verdict: Approve** ✅\n\nLooks right.`, { created_at: at });

export const changesComment = (shaPrefix, at = "2026-08-21T12:00:00Z") =>
  comment(`## Review — Task 2: Something (${shaPrefix})\n\n**Verdict: Changes requested** 🔁\n\nOne thing.`, { created_at: at });

export const readyComment = (sha, at = "2026-08-21T13:00:00Z") =>
  comment(`Ready for re-review @ ${sha}`, { created_at: at });

/** Where #97 lives. Not a round milestone — and, per the protocol, pickable all the same. */
export const MILESTONE_BACKLOG = { title: "Post-MVP polish backlog", number: 4, state: "open" };

export const georg = { login: "georglundesgaard" };

/**
 * A claim comment, protocol §implementer.4: `Implementing — <clone>, branch <branch>`. All agents
 * share one GitHub account, so the clone name in the body is the only identity a claim carries.
 */
export const claimComment = (clone, branch, at = "2026-08-21T12:00:00Z") =>
  comment(`Implementing — ${clone}, branch ${branch}`, { created_at: at });

/**
 * #163's Blocked-by wording, verbatim. Two blockers in one sentence, which the single-match
 * `BLOCKED_BY.exec` read as one — the bug behind issue #173.
 */
export const MULTI_BLOCKER_BODY =
  "Part of Epic #158. Implement exactly per **Task 5** in the round-5 plan. " +
  "Blocked by #162 (stack this task's branch on its branch/PR) AND by #148 " +
  "(round 4 — reuses `forceLabel` from `ui/orders.ts`; do not start before both " +
  "are merged or stacked under you).";
