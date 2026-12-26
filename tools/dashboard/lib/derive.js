/**
 * Pure derivation: GitHub JSON in, view model out. No network, no clock, no globals — `now` is
 * always passed in — so every rule here is unit-testable against fixtures.
 *
 * The point of this module is that the dashboard reports the PROTOCOL, not the labels. A label
 * is a routing hint that can be stale; `docs/superpowers/agent-protocol.md` is explicit that the
 * verdict comment's sha is the authority, and an `approved` label whose sha no longer matches
 * the head means "re-review", never "merge". Everything below follows that document.
 */

/** Review comments look like `## Review — <title> (<short-sha>)`. The sha is the authority. */
const REVIEW_HEADER = /^##\s*Review\s*[—-].*\(([0-9a-fA-F]{7,40})\)\s*$/m;
const VERDICT_APPROVE = /\*\*Verdict:\s*Approve\*\*/i;
const VERDICT_CHANGES = /\*\*Verdict:\s*Changes requested\*\*/i;
/** The implementer's re-review signal, anchored to the start of a line so a review QUOTING it
 *  back (markdown blockquote, `> Ready for re-review …`) is not mistaken for the signal. */
const READY_FOR_REREVIEW = /^[ \t]*Ready for re-review/im;
/** Protocol §implementer.4's claim: `Implementing — <clone>, branch <branch>`. All agents share
 *  one GitHub account, so the clone name in the body is the only identity a claim carries — which
 *  is why this is parsed rather than read off `assignee`. Line-anchored for the same reason
 *  READY_FOR_REREVIEW is: a comment quoting a claim back is not itself a claim. */
const CLAIM = /^[ \t]*Implementing\s*[—–-]\s*([^,\n]+?)\s*(?:,\s*branch\s+(\S+))?\s*$/im;
const TASK_TITLE = /^Task\s+\d+:/;
/**
 * A "Blocked by" clause runs to the end of its sentence, and may name SEVERAL issues: #163 said
 * "Blocked by #162 (…) AND by #148 (…)". Matching one `#N` read that as a single blocker and
 * offered #163 as the next pick while #148 was still unmerged with nothing open (issue #173).
 * The sentence boundary is the scope: `Part of #158.` in an earlier sentence is context, not a
 * blocker, and must not be swept in.
 */
const BLOCKED_BY_CLAUSE = /Blocked by[^.\n]*/gi;
const ISSUE_REF = /#(\d+)/g;

/** Two hours, the protocol's staleness threshold for a claimed-but-silent issue. */
const STALE_CLAIM_MS = 2 * 60 * 60 * 1000;

const labelNames = (x) => (x.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
const hasLabel = (x, name) => labelNames(x).includes(name);
const at = (c) => new Date(c.created_at ?? 0).getTime();

/**
 * The current verdict for a PR, or null when there is none.
 *
 * Requires BOTH a header carrying a sha and a verdict line: a comment with one but not the other
 * is malformed, and the issue is explicit that malformed headers must degrade to "no verdict"
 * rather than throw — a parse failure that silently read as "approved" would be the worst
 * possible failure mode here.
 */
export function latestVerdict(comments = []) {
  const parsed = comments
    .map((c) => {
      const header = REVIEW_HEADER.exec(c.body ?? "");
      if (!header) return null;
      const verdict = VERDICT_APPROVE.test(c.body) ? "approve"
        : VERDICT_CHANGES.test(c.body) ? "changes-requested"
        : null;
      if (!verdict) return null;
      return { verdict, shaPrefix: header[1], at: at(c), author: c.user?.login };
    })
    .filter(Boolean)
    .sort((a, b) => a.at - b.at);
  return parsed.length ? parsed[parsed.length - 1] : null;
}

/** The verdict's sha is a short prefix; the head is full. Compare case-insensitively by prefix. */
export function shaMatches(shaPrefix, headSha) {
  if (!shaPrefix || !headSha) return false;
  return headSha.toLowerCase().startsWith(shaPrefix.toLowerCase());
}

/** Protocol §reviewer.2: no verdict at all, a verdict against a different sha, or a
 *  "Ready for re-review" that landed after the last verdict. */
export function prNeedsReview(pr, comments = []) {
  const v = latestVerdict(comments);
  if (!v) return true;
  if (!shaMatches(v.shaPrefix, pr.head?.sha)) return true;
  return comments.some((c) => READY_FOR_REREVIEW.test(c.body ?? "") && at(c) > v.at);
}

/**
 * Every reason this PR is not mergeable right now, in the protocol's own terms. Empty means
 * eligible. Reported as a list rather than a boolean because the dashboard's job is to say WHY
 * a PR is sitting there, which is the question a human actually has.
 */
export function mergeBlockers(pr, comments = []) {
  const blockers = [];
  const base = pr.base?.ref;
  if (base && base !== "main") {
    blockers.push(`stacked on \`${base}\` — that ancestor must merge first`);
  }
  if (hasLabel(pr, "needs-human")) {
    blockers.push("`needs-human` present — held for Georg");
  }
  const v = latestVerdict(comments);
  if (!v) {
    blockers.push("no verdict yet");
  } else if (v.verdict !== "approve") {
    blockers.push("latest verdict is Changes requested");
  } else if (!shaMatches(v.shaPrefix, pr.head?.sha)) {
    blockers.push(`verdict sha \`${v.shaPrefix}\` is stale against head \`${(pr.head?.sha ?? "").slice(0, 7)}\``);
  }
  if (!hasLabel(pr, "approved")) {
    blockers.push("`approved` label missing");
  }
  return blockers;
}

/**
 * A task issue belongs to the LIVE view only if its milestone is still open (or it has none —
 * a task outside every round is a stray worth seeing, not worth hiding). Finished rounds leave
 * dozens of closed task issues behind; including them would bury the handful that matter and,
 * worse, could hand the implementer lane a pick from a round that shipped months ago.
 */
const inLiveRound = (i) => !i.milestone || i.milestone.state !== "closed";

const taskIssues = (issues) => issues.filter((i) => hasLabel(i, "task") && !i.pull_request && inLiveRound(i));

const openTaskIssues = (issues) => taskIssues(issues).filter((i) => i.state !== "closed");

/**
 * Assignees are people. Protocol §implementer.2: an assigned issue is Georg's — a physical-device
 * check, a Railway step — and never agent work, whatever its milestone. This is the ONLY
 * structural exclusion beyond the labels; a milestone-based one was tried and rejected as too
 * rigid, because leftovers and backlog items are legitimately grabbable.
 */
export function hasHumanAssignee(issue) {
  const list = issue.assignees ?? (issue.assignee ? [issue.assignee] : []);
  return list.length > 0;
}

/**
 * Protocol §implementer.7: a PR whose latest verdict is Changes requested, with no
 * "Ready for re-review" after it, is waiting on the implementer. Once that comment lands the
 * ball is back with the reviewer and the PR leaves the implementer's lane.
 *
 * DO NOT route `warnings()` through this function. It looks like the same rule the
 * `changes-requested` branch of `warnings()` encodes inline, and it is not: this one gates on the
 * latest VERDICT COMMENT, that one gates on the LABEL. They are asking different questions —
 * this answers "what should the agent do now", the warning answers "does this PR's label lie" —
 * and the two diverge in both directions:
 *
 *   A) label cleared, no "Ready for re-review" yet → awaitingRework TRUE, no warning.
 *      §implementer.7 caught mid-step. The verdict stands, so the lane must still show the PR;
 *      the label is already truthful, so there is nothing to warn about.
 *
 *   B) stale `changes-requested` label over a later Approve → awaitingRework FALSE, warning FIRES.
 *      Label drift, which is the whole point of the warnings panel. The ball is with the
 *      coordinator, so the lane is right to stay quiet.
 *
 * Unifying them drops case B's warning, the higher-severity of the two. Both cases are pinned in
 * `test/derive.test.js` under "a DELIBERATE divergence (issue #138)"; if you mean to change either
 * behaviour, change it deliberately and move those tests with you.
 */
export function awaitingRework(pr, comments = []) {
  const v = latestVerdict(comments);
  if (!v || v.verdict !== "changes-requested") return false;
  return !comments.some((c) => READY_FOR_REREVIEW.test(c.body ?? "") && at(c) > v.at);
}

/** Every issue named in every "Blocked by" clause of a body, deduped and in order of appearance. */
export function blockerNumbers(body = "") {
  const out = new Set();
  for (const [clause] of body.matchAll(BLOCKED_BY_CLAUSE)) {
    for (const [, n] of clause.matchAll(ISSUE_REF)) out.add(Number(n));
  }
  return [...out];
}

/** Protocol §implementer.3: a "Blocked by #N" is satisfied when the blocker is closed, or when
 *  its PR is already open (you stack on it). An unknown number counts as satisfied — it is a
 *  reference to something outside the fetched set, not evidence of unfinished work. */
function blockerSatisfied(issue, issues, prs) {
  // EVERY blocker, not the first: an issue is implementable only when all of them are satisfied.
  return blockerNumbers(issue.body ?? "").every((n) => {
    const blocker = issues.find((i) => i.number === n);
    if (!blocker || blocker.state === "closed") return true;
    return prs.some((p) => p.closesIssue === n && p.state !== "closed");
  });
}

/**
 * Who owns a claimed issue, or null when nothing on it parses as a claim.
 *
 * The EARLIEST claim wins, which is protocol §implementer.4's race rule verbatim: a clone that
 * finds an earlier `Implementing —` comment yields and takes the next candidate, so the earlier
 * comment is the one that still holds the issue. Reading the newest instead would hand the issue
 * to whichever clone yielded.
 */
export function claimOwner(comments = []) {
  const claims = comments
    .map((c) => {
      const m = CLAIM.exec(c.body ?? "");
      return m ? { clone: m[1].trim(), branch: m[2] ?? null, at: at(c) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.at - b.at);
  return claims.length ? claims[0] : null;
}

/**
 * Protocol §implementer.1-7 for a FLEET of implementers, not one (issue #173).
 *
 * Since `2e0c5d0` several clones run concurrently, and two things follow that the old
 * single-implementer shape could not express:
 *
 *   - Work is per-clone. Returning only the lowest `in-progress` issue made a second clone's
 *     claim invisible outside the pipeline column, so `clones` carries every claim and every
 *     rework PR, grouped by the clone that owns it.
 *   - Rework no longer suppresses the pick. §implementer.7 binds the CLAIMING clone to its
 *     review; every other clone is free, so `next` is exactly what one of them would take and
 *     is reported alongside the rework rather than behind it.
 *
 * `state` still names the most urgent thing in the lane (rework > working > next > idle) — that
 * ordering is #133's and does not move; what changed is that it no longer hides the rest.
 */
export function implementerLane(issues, prs = [], commentsByPr = {}, commentsByIssue = {}) {
  const tasks = openTaskIssues(issues);

  const rework = taskPrs(prs)
    .filter((p) => awaitingRework(p, commentsByPr[p.number] ?? []))
    .sort((a, b) => a.number - b.number);

  const claimed = tasks.filter((i) => hasLabel(i, "in-progress")).sort((a, b) => a.number - b.number);

  // Keyed by clone name; `null` is the unattributed bucket — an `in-progress` issue whose comments
  // carry no parseable claim. It is shown AS unattributed rather than guessed at: inventing an
  // owner would tell another clone the work is taken when nothing says so.
  const groups = new Map();
  const bucket = (clone) => {
    if (!groups.has(clone)) groups.set(clone, { clone, issues: [], prs: [] });
    return groups.get(clone);
  };

  for (const i of claimed) {
    const owner = claimOwner(commentsByIssue[i.number] ?? []);
    // The branch rides on the claim, not the group: one clone can hold more than one issue, and
    // each claim names its own branch.
    bucket(owner?.clone ?? null).issues.push({ ...i, branch: owner?.branch ?? null });
  }
  for (const p of rework) {
    // A PR's owner is whoever claimed the issue it closes — the PR itself carries no clone name.
    // By the time a PR exists its issue is `in-review`, not `in-progress`, which is why
    // `commentsByIssue` covers both states (see lib/github.js).
    const owner = claimOwner(commentsByIssue[p.closesIssue] ?? []);
    bucket(owner?.clone ?? null).prs.push(p);
  }

  const clones = [...groups.values()].sort((a, b) => {
    if (a.clone === b.clone) return 0;
    // Unattributed last: it is the one group that names nobody, so it reads as a footnote.
    if (a.clone === null) return 1;
    if (b.clone === null) return -1;
    return a.clone.localeCompare(b.clone);
  });

  const candidates = tasks
    // §implementer.2, in the protocol's own order. `draft` means the spec is still settling and
    // the author has not handed it over; `needs-human` and an assignee both mean it is Georg's.
    .filter((i) => !hasLabel(i, "in-progress") && !hasLabel(i, "in-review"))
    .filter((i) => !hasLabel(i, "draft"))
    .filter((i) => !hasLabel(i, "needs-human"))
    .filter((i) => !hasHumanAssignee(i))
    .filter((i) => blockerSatisfied(i, issues, prs))
    .sort((a, b) => a.number - b.number);
  const next = candidates[0] ?? null;

  const state = rework.length ? "rework" : claimed.length ? "working" : next ? "next" : "idle";
  const note =
    state === "rework" ? "changes requested — the claiming clone fixes it before picking up new work"
    : state === "working" ? "claimed and in progress"
    : state === "next" ? "next unclaimed pick"
    : "no unclaimed agent tasks";

  return { state, clones, next, note };
}

/**
 * Protocol §Georg (human): everything that waits on a person, in one place.
 *
 * Three sources, deliberately: `needs-human` PRs (what the old separate "Waiting on Georg" panel
 * showed), `needs-human` ISSUES (invisible to the dashboard until now — the gap this lane exists
 * to close), and issues with a human assignee, which the implementer lane skips and the pipeline
 * badges but which had nowhere to actually surface.
 *
 * Unlike every other lane this one does NOT filter to `Task N:` titles. The other lanes model
 * agents, which only act on round tasks; a `needs-human` label is an explicit request for a
 * person's attention, and a title convention must not hide it.
 */
export function humanLane(issues = [], prs = []) {
  const entries = [];

  for (const pr of prs.filter((p) => p.state !== "closed" && hasLabel(p, "needs-human")).sort((a, b) => a.number - b.number)) {
    entries.push({ kind: "pr", number: pr.number, title: pr.title, reasons: ["needs-human"] });
  }

  // The two issue sources are scoped ASYMMETRICALLY on purpose.
  //
  // `needs-human` is read from every open issue, task-labelled or not: it is an explicit
  // escalation, and the same argument that makes this lane ignore the `Task N:` title convention
  // applies to the `task` label. A question or a bug report can need a person just as much.
  //
  // The assignee source stays narrowed to task issues. An assignee on some ordinary issue is
  // ordinary human work, not an escalation; sweeping every assigned issue in the repo in here
  // would bury the signal this lane exists to carry.
  const assignable = new Set(openTaskIssues(issues).filter(hasHumanAssignee).map((i) => i.number));
  const openIssues = issues.filter((i) => !i.pull_request && i.state !== "closed");

  for (const i of openIssues.sort((a, b) => a.number - b.number)) {
    // Order matters and is not alphabetical: a label is an explicit escalation, an assignee is a
    // standing fact, so the escalation reads first. One entry either way — an issue that is both
    // is still one thing to look at.
    const reasons = [];
    if (hasLabel(i, "needs-human")) reasons.push("needs-human");
    if (assignable.has(i.number)) reasons.push("assigned");
    if (reasons.length) entries.push({ kind: "issue", number: i.number, title: i.title, reasons });
  }

  return entries.length
    ? { state: "working", entries, note: "waiting on Georg" }
    : { state: "idle", entries: [], note: "nothing waiting on Georg" };
}

const taskPrs = (prs) => prs.filter((p) => p.state !== "closed" && TASK_TITLE.test(p.title ?? ""));

/** Session reports are `Playtest <date> — <lens> lens (<range>)`; bug issues share the
 *  `feedback` label but not this title, and must not read as sessions. */
const SESSION_TITLE = /^Playtest\b/;

const feedbackIssues = (issues) => issues.filter((i) => hasLabel(i, "feedback") && !i.pull_request);

/**
 * Protocol §playtester, from its own signals (issue #181):
 *
 *   - An OPEN `feedback`+`draft` issue IS the running session — the playtester files the report
 *     as draft at session start and removes `draft` at the end. A draft older than the
 *     protocol's 2h staleness threshold is a crashed session, not a long one.
 *   - The newest non-draft `Playtest …` issue is the last session, open or closed — triage
 *     closes them, so the closed ones are most of the history.
 *   - OPEN non-draft `feedback` issues are the coordinator's triage queue: the protocol says an
 *     open non-draft feedback issue means untriaged, closed means reviewed.
 */
export function playtesterLane(issues, now = new Date()) {
  const feedback = feedbackIssues(issues);
  const byNewest = (a, b) => new Date(b.created_at ?? 0) - new Date(a.created_at ?? 0);

  const running = feedback
    .filter((i) => i.state !== "closed" && hasLabel(i, "draft"))
    .sort(byNewest)[0] ?? null;
  const stale = running != null &&
    now.getTime() - new Date(running.created_at ?? 0).getTime() > STALE_CLAIM_MS;

  const lastSession = feedback
    .filter((i) => !hasLabel(i, "draft") && SESSION_TITLE.test(i.title ?? ""))
    .sort(byNewest)
    .map((i) => ({ number: i.number, title: i.title, state: i.state }))[0] ?? null;

  const untriaged = feedback
    .filter((i) => i.state !== "closed" && !hasLabel(i, "draft"))
    .sort((a, b) => a.number - b.number)
    .map((i) => ({ number: i.number, title: i.title }));

  const state = stale ? "stale" : running ? "working" : "idle";
  const note =
    stale ? "playtest session stale — likely crashed"
    : running ? "playtest running"
    : untriaged.length ? `${untriaged.length} feedback issue${untriaged.length === 1 ? "" : "s"} awaiting triage`
    : "all feedback triaged";

  return {
    state,
    running: running ? { number: running.number, title: running.title, since: running.created_at ?? null } : null,
    lastSession,
    untriaged,
    note,
  };
}

/** Protocol §reviewer.1-2. */
export function reviewerLane(prs, commentsByPr = {}) {
  const pending = taskPrs(prs).filter((p) => prNeedsReview(p, commentsByPr[p.number] ?? []));
  return pending.length
    ? { state: "working", prs: pending, note: "head commit has no matching verdict" }
    : { state: "idle", prs: [], note: "every open PR has a verdict at its head" };
}

/** Protocol §coordinator merge eligibility, with the blocking reason for everything else. */
export function coordinatorLane(prs, commentsByPr = {}) {
  const open = taskPrs(prs);
  const mergeable = [];
  const blocked = [];
  for (const pr of open) {
    const blockers = mergeBlockers(pr, commentsByPr[pr.number] ?? []);
    if (blockers.length === 0) mergeable.push(pr);
    else blocked.push({ ...pr, blockers });
  }
  return {
    state: mergeable.length ? "working" : "idle",
    mergeable,
    blocked,
    note: mergeable.length ? "eligible to merge now" : "nothing currently eligible",
  };
}

/** The three states the protocol tells the coordinator to watch for, plus the stale-label trap. */
export function warnings(prs, commentsByPr = {}, issues = [], now = new Date()) {
  const out = [];
  for (const pr of taskPrs(prs)) {
    const comments = commentsByPr[pr.number] ?? [];
    const v = latestVerdict(comments);

    // The stale-label trap has two shapes and both mean re-review: a verdict against an older
    // sha, and an `approved` label with no verdict comment behind it at all.
    if (hasLabel(pr, "approved")) {
      if (!v) {
        out.push({
          severity: "high",
          message: `#${pr.number} carries \`approved\` but has no verdict comment at all — that means re-review, not merge.`,
        });
      } else if (!shaMatches(v.shaPrefix, pr.head?.sha)) {
        out.push({
          severity: "high",
          message: `#${pr.number} carries \`approved\` but its verdict sha \`${v.shaPrefix}\` is stale against head \`${(pr.head?.sha ?? "").slice(0, 7)}\` — that means re-review, not merge.`,
        });
      }
    }
    // LABEL-gated on purpose, not the verdict-gated `awaitingRework` — see the note on that
    // function. This branch is about the label lying; that one is about what the agent does next.
    if (hasLabel(pr, "changes-requested")) {
      const replied = v && comments.some((c) => READY_FOR_REREVIEW.test(c.body ?? "") && at(c) > v.at);
      if (!replied) {
        out.push({ severity: "medium", message: `#${pr.number} has changes requested with no implementer response yet.` });
      }
    }
  }
  for (const i of openTaskIssues(issues)) {
    if (!hasLabel(i, "in-progress")) continue;
    const age = now.getTime() - new Date(i.updated_at ?? 0).getTime();
    if (age > STALE_CLAIM_MS) {
      out.push({
        severity: "medium",
        message: `#${i.number} has been \`in-progress\` with no activity for ${Math.floor(age / 3600000)}h — the protocol allows re-claiming after 2h.`,
      });
    }
  }
  // A playtest session issue stays `draft` from session start to session end; the protocol calls
  // a draft older than ~2h a crashed session. Aged from created_at, not updated_at — the draft is
  // the "session in progress" signal, and it is the session's START that bounds a healthy run.
  for (const i of feedbackIssues(issues)) {
    if (i.state === "closed" || !hasLabel(i, "draft")) continue;
    const age = now.getTime() - new Date(i.created_at ?? 0).getTime();
    if (age > STALE_CLAIM_MS) {
      out.push({
        severity: "medium",
        message: `#${i.number} is a playtest session draft ${Math.floor(age / 3600000)}h old — likely a crashed session.`,
      });
    }
  }
  return out;
}

/** Which column a task sits in. Multiple rounds can be live at once, so group by milestone. */
export function taskPipeline(issues, prs = []) {
  const groups = new Map();
  for (const i of taskIssues(issues)) {
    const pr = prs.find((p) => p.closesIssue === i.number);
    // "Merged" means a PR actually merged — not merely that the issue is closed. Round 3's
    // Task 4 was closed as not-needed after profiling with no PR at all, and a PR can also be
    // closed unmerged; calling either "merged" would overstate what happened. This requires the
    // caller to pass CLOSED prs too, since a merged PR is by definition no longer open.
    const stage =
      i.state === "closed" ? (pr?.merged_at ? "merged" : "closed")
      : hasLabel(i, "in-progress") ? "in-progress"
      : hasLabel(i, "in-review") ? (pr && hasLabel(pr, "approved") ? "approved" : "in-review")
      // Before `human`: a draft is not waiting on anyone yet, it is still being written.
      : hasLabel(i, "draft") ? "draft"
      // "unclaimed" reads as work waiting for an agent to pick up. An assigned issue is waiting
      // for a person, which is a different thing to be looking at.
      : hasHumanAssignee(i) ? "human"
      : "unclaimed";
    const key = i.milestone?.title ?? "no milestone";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ number: i.number, title: i.title, stage, pr: pr?.number ?? null, labels: labelNames(i) });
  }
  return [...groups.entries()].map(([milestone, tasks]) => ({
    milestone,
    tasks: tasks.sort((a, b) => a.number - b.number),
  }));
}

/** The whole view model, assembled from one poll's worth of GitHub payloads. */
/**
 * @param linkPrs PRs used only to link an issue to its PR in the pipeline — must include CLOSED
 *   ones, or nothing that actually shipped can ever read as "merged". The lanes deliberately do
 *   NOT use this set: an agent only ever acts on open PRs.
 */
export function deriveState({ issues = [], prs = [], linkPrs = null, commentsByPr = {}, commentsByIssue = {}, now = new Date() }) {
  return {
    generatedAt: now.toISOString(),
    lanes: {
      implementer: implementerLane(issues, prs, commentsByPr, commentsByIssue),
      reviewer: reviewerLane(prs, commentsByPr),
      coordinator: coordinatorLane(prs, commentsByPr),
      playtester: playtesterLane(issues, now),
      human: humanLane(issues, prs),
    },
    warnings: warnings(prs, commentsByPr, issues, now),
    pipeline: taskPipeline(issues, linkPrs ?? prs),
  };
}
