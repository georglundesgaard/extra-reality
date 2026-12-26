import test from "node:test";
import assert from "node:assert/strict";
import {
  latestVerdict,
  prNeedsReview,
  mergeBlockers,
  awaitingRework,
  implementerLane,
  humanLane,
  playtesterLane,
  reviewerLane,
  coordinatorLane,
  warnings,
  taskPipeline,
  deriveState,
} from "../lib/derive.js";
import {
  HEAD_SHA_APPROVED, HEAD_SHA_STALE, HEAD_SHA_UNREVIEWED,
  MILESTONE_R2, MILESTONE_R3, MILESTONE_DONE, MILESTONE_BACKLOG,
  issue, pull, comment, approveComment, changesComment, readyComment,
  claimComment, MULTI_BLOCKER_BODY, georg,
} from "./fixtures.js";

const NOW = new Date("2026-08-21T14:00:00Z");

test("latestVerdict: reads the verdict and its sha from the review header", () => {
  const v = latestVerdict([approveComment(HEAD_SHA_APPROVED.slice(0, 7))]);
  assert.equal(v.verdict, "approve");
  assert.equal(v.shaPrefix, HEAD_SHA_APPROVED.slice(0, 7));
});

test("latestVerdict: the LAST review comment wins, not the first", () => {
  const v = latestVerdict([
    changesComment(HEAD_SHA_STALE.slice(0, 7), "2026-08-21T10:00:00Z"),
    approveComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T12:00:00Z"),
  ]);
  assert.equal(v.verdict, "approve");
});

test("latestVerdict: no review comments means no verdict, not a throw", () => {
  assert.equal(latestVerdict([]), null);
  assert.equal(latestVerdict([comment("just chatting")]), null);
});

test("latestVerdict: a malformed header degrades to no verdict rather than throwing", () => {
  // Verdict line present but the '## Review — … (sha)' header is missing its sha.
  assert.equal(latestVerdict([comment("## Review — Task 9\n**Verdict: Approve** ✅")]), null);
});

test("prNeedsReview: true when there is no verdict at all", () => {
  assert.equal(prNeedsReview(pull(1, "Task 1: X", []), []), true);
});

test("prNeedsReview: false when the verdict sha matches the head", () => {
  const pr = pull(1, "Task 1: X", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  assert.equal(prNeedsReview(pr, [approveComment(HEAD_SHA_APPROVED.slice(0, 7))]), false);
});

test("prNeedsReview: true when the verdict sha is stale against the head", () => {
  const pr = pull(1, "Task 1: X", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  assert.equal(prNeedsReview(pr, [approveComment(HEAD_SHA_STALE.slice(0, 7))]), true);
});

test("prNeedsReview: true when 'Ready for re-review' lands after the last verdict", () => {
  const pr = pull(1, "Task 1: X", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const comments = [
    changesComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z"),
    readyComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T11:00:00Z"),
  ];
  assert.equal(prNeedsReview(pr, comments), true);
});

test("mergeBlockers: an approved PR at head with no needs-human is eligible", () => {
  const pr = pull(1, "Task 1: X", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  assert.deepEqual(mergeBlockers(pr, [approveComment(HEAD_SHA_APPROVED.slice(0, 7))]), []);
});

test("mergeBlockers: needs-human blocks", () => {
  const pr = pull(1, "Task 1: X", ["approved", "needs-human"], { head: { sha: HEAD_SHA_APPROVED } });
  const blockers = mergeBlockers(pr, [approveComment(HEAD_SHA_APPROVED.slice(0, 7))]);
  assert.ok(blockers.some((b) => /needs-human/.test(b)));
});

test("mergeBlockers: a stale verdict sha blocks even with the approved label", () => {
  const pr = pull(1, "Task 1: X", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const blockers = mergeBlockers(pr, [approveComment(HEAD_SHA_STALE.slice(0, 7))]);
  assert.ok(blockers.some((b) => /stale|sha/i.test(b)));
});

test("mergeBlockers: a PR based on another branch is flagged as stacked", () => {
  const pr = pull(1, "Task 2: X", ["approved"], {
    head: { sha: HEAD_SHA_APPROVED },
    base: { ref: "r3-task-1-something" },
  });
  const blockers = mergeBlockers(pr, [approveComment(HEAD_SHA_APPROVED.slice(0, 7))]);
  assert.ok(blockers.some((b) => /stacked|r3-task-1-something/.test(b)));
});

test("implementerLane: reports the claimed in-progress issue", () => {
  const issues = [issue(10, "Task 1: A", ["task"]), issue(11, "Task 2: B", ["task", "in-progress"])];
  const lane = implementerLane(issues, []);
  assert.equal(lane.state, "working");
  assert.deepEqual(lane.clones.flatMap((c) => c.issues.map((i) => i.number)), [11]);
  assert.equal(lane.next.number, 10, "and the unclaimed issue is still free for another clone");
});

test("implementerLane: with nothing claimed, picks the lowest unclaimed task issue", () => {
  const issues = [
    issue(12, "Task 3: C", ["task"]),
    issue(10, "Task 1: A", ["task", "in-review"]),
    issue(11, "Task 2: B", ["task"]),
  ];
  const lane = implementerLane(issues, []);
  assert.equal(lane.state, "next");
  assert.equal(lane.next.number, 11, "in-review issues are not candidates");
});

test("implementerLane: idle when every task issue is claimed or in review", () => {
  const issues = [issue(10, "Task 1: A", ["task", "in-review"])];
  assert.equal(implementerLane(issues, []).state, "idle");
});

test("implementerLane: an unsatisfied 'Blocked by' keeps an issue out of the running", () => {
  const blocked = issue(11, "Task 2: B", ["task"], { body: "Blocked by #10 (stack on it)." });
  const blocker = issue(10, "Task 1: A", ["task", "in-review"]);
  // #10 is open and has no open PR, so #11 is not yet pickable and the lane is idle.
  const lane = implementerLane([blocker, blocked], []);
  assert.equal(lane.state, "idle");
});

test("implementerLane: a 'Blocked by' whose PR is open IS satisfied", () => {
  const blocked = issue(11, "Task 2: B", ["task"], { body: "Blocked by #10." });
  const blocker = issue(10, "Task 1: A", ["task", "in-review"]);
  const prs = [{ ...pull(50, "Task 1: A", []), closesIssue: 10 }];
  const lane = implementerLane([blocker, blocked], prs);
  assert.equal(lane.state, "next");
  assert.equal(lane.next.number, 11);
});

test("reviewerLane: lists PRs whose head has no matching verdict", () => {
  const reviewed = pull(1, "Task 1: A", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const fresh = pull(2, "Task 2: B", [], { head: { sha: HEAD_SHA_UNREVIEWED } });
  const lane = reviewerLane([reviewed, fresh], {
    1: [approveComment(HEAD_SHA_APPROVED.slice(0, 7))],
    2: [],
  });
  assert.equal(lane.state, "working");
  assert.deepEqual(lane.prs.map((p) => p.number), [2]);
});

test("reviewerLane: ignores PRs that are not 'Task N:' work", () => {
  const chore = pull(3, "chore: bump deps", []);
  assert.equal(reviewerLane([chore], { 3: [] }).state, "idle");
});

test("coordinatorLane: separates mergeable from blocked, with the reason", () => {
  const ok = pull(1, "Task 1: A", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const held = pull(2, "Task 2: B", ["approved", "needs-human"], { head: { sha: HEAD_SHA_APPROVED } });
  const lane = coordinatorLane([ok, held], {
    1: [approveComment(HEAD_SHA_APPROVED.slice(0, 7))],
    2: [approveComment(HEAD_SHA_APPROVED.slice(0, 7))],
  });
  assert.deepEqual(lane.mergeable.map((p) => p.number), [1]);
  assert.equal(lane.blocked.length, 1);
  assert.ok(/needs-human/.test(lane.blocked[0].blockers.join(" ")));
});

test("warnings: an approved label with a stale verdict sha is flagged", () => {
  const pr = pull(1, "Task 1: A", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const w = warnings([pr], { 1: [approveComment(HEAD_SHA_STALE.slice(0, 7))] }, [], NOW);
  assert.ok(w.some((x) => /stale/i.test(x.message)));
});

test("warnings: an in-progress issue idle for over two hours is flagged", () => {
  const stale = issue(10, "Task 1: A", ["task", "in-progress"], { updated_at: "2026-08-21T09:00:00Z" });
  const fresh = issue(11, "Task 2: B", ["task", "in-progress"], { updated_at: "2026-08-21T13:50:00Z" });
  const w = warnings([], {}, [stale, fresh], NOW);
  const flagged = w.filter((x) => /no activity/i.test(x.message));
  assert.equal(flagged.length, 1);
  assert.ok(flagged[0].message.includes("#10"));
});

test("warnings: changes-requested with no implementer reply is flagged", () => {
  const pr = pull(1, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const w = warnings([pr], { 1: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))] }, [], NOW);
  assert.ok(w.some((x) => /changes requested/i.test(x.message)));
});

test("warnings: changes-requested WITH a ready-for-re-review reply is not flagged", () => {
  const pr = pull(1, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const comments = [
    changesComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z"),
    readyComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T11:00:00Z"),
  ];
  const w = warnings([pr], { 1: comments }, [], NOW);
  assert.equal(w.filter((x) => /changes requested/i.test(x.message)).length, 0);
});

test("taskPipeline: places each issue in its stage and groups by milestone", () => {
  const issues = [
    issue(10, "Task 1: A", ["task"]),
    issue(11, "Task 2: B", ["task", "in-progress"]),
    issue(12, "Task 3: C", ["task", "in-review"]),
    issue(13, "Task 4: D", ["task"], { state: "closed", milestone: MILESTONE_R2 }),
    issue(14, "Task 5: E", ["task"], { state: "closed", milestone: MILESTONE_R2 }),
  ];
  const prs = [
    { ...pull(50, "Task 3: C", ["approved"]), closesIssue: 12 },
    { ...pull(51, "Task 5: E", []), state: "closed", merged_at: "2026-08-21T10:00:00Z", closesIssue: 14 },
  ];
  const groups = taskPipeline(issues, prs);
  const r3 = groups.find((g) => g.milestone === MILESTONE_R3.title);
  assert.equal(r3.tasks.find((t) => t.number === 10).stage, "unclaimed");
  assert.equal(r3.tasks.find((t) => t.number === 11).stage, "in-progress");
  assert.equal(r3.tasks.find((t) => t.number === 12).stage, "approved");
  const r2 = groups.find((g) => g.milestone === MILESTONE_R2.title);
  // Closed with a PR is "merged"; closed without one is "closed" — see the dedicated test below.
  assert.equal(r2.tasks.find((t) => t.number === 13).stage, "closed");
  assert.equal(r2.tasks.find((t) => t.number === 14).stage, "merged");
});

test("deriveState: assembles every panel, including the human lane", () => {
  const issues = [issue(10, "Task 1: A", ["task"])];
  const prs = [pull(1, "Task 1: A", ["approved", "needs-human"], { head: { sha: HEAD_SHA_APPROVED } })];
  const state = deriveState({
    issues, prs,
    commentsByPr: { 1: [approveComment(HEAD_SHA_APPROVED.slice(0, 7))] },
    now: NOW,
  });
  assert.ok(state.lanes.implementer && state.lanes.reviewer && state.lanes.coordinator);
  assert.deepEqual(state.lanes.human.entries.map((e) => e.number), [1]);
  assert.ok(Array.isArray(state.warnings));
  assert.ok(Array.isArray(state.pipeline));
  assert.equal(state.generatedAt, NOW.toISOString());
});

test("closed milestones are excluded everywhere — the live view is about live rounds", () => {
  // A finished round leaves dozens of task issues behind. Including them would bury the
  // handful that matter and, worse, could hand the implementer lane a years-old pick.
  const live = issue(20, "Task 1: Live", ["task"]);
  const done = issue(2, "Task 1: Ancient", ["task"], { milestone: MILESTONE_DONE });

  assert.equal(implementerLane([done, live], []).next.number, 20,
    "must not pick the lower-numbered issue from a closed milestone");

  const milestones = taskPipeline([done, live], []).map((g) => g.milestone);
  assert.ok(!milestones.includes(MILESTONE_DONE.title));
  assert.ok(milestones.includes(MILESTONE_R3.title));
});

test("an issue with no milestone at all is still surfaced rather than silently dropped", () => {
  const stray = issue(30, "Task 9: Stray", ["task"], { milestone: null });
  const groups = taskPipeline([stray], []);
  assert.ok(groups.some((g) => /no milestone/i.test(g.milestone)),
    "a task issue outside every round should be visible, not hidden");
});

test("a task closed by a MERGED pr reads as merged, even though that PR is no longer open", () => {
  // The trap this pins: merged PRs are closed, so they are absent from an open-PRs fetch. If
  // linkage only ever sees open PRs, nothing that actually shipped can ever read as "merged" —
  // which is precisely what the first render of this dashboard showed for every merged task.
  const shipped = issue(50, "Task 1: Shipped", ["task"], { state: "closed" });
  const mergedPr = {
    ...pull(70, "Task 1: Shipped", []),
    state: "closed",
    merged_at: "2026-08-21T10:00:00Z",
    closesIssue: 50,
  };
  const tasks = taskPipeline([shipped], [mergedPr])[0].tasks;
  assert.equal(tasks.find((t) => t.number === 50).stage, "merged");
});

test("a task whose PR was closed WITHOUT merging does not read as merged", () => {
  const abandoned = issue(51, "Task 2: Abandoned", ["task"], { state: "closed" });
  const closedPr = { ...pull(71, "Task 2: Abandoned", []), state: "closed", merged_at: null, closesIssue: 51 };
  const tasks = taskPipeline([abandoned], [closedPr])[0].tasks;
  assert.equal(tasks.find((t) => t.number === 51).stage, "closed");
});

test("a closed task with no PR reads as 'closed', not 'merged'", () => {
  // Round 3's Task 4 was closed as not-needed after profiling — nothing was ever merged for it.
  // Labelling that "merged" would overstate what happened, which is exactly the kind of small
  // lie a status board must not tell.
  const closedNoPr = issue(40, "Task 4: Measured, not needed", ["task"], { state: "closed" });
  const closedWithPr = issue(41, "Task 5: Shipped", ["task"], { state: "closed" });
  const prs = [{ ...pull(60, "Task 5: Shipped", []), state: "closed", merged_at: "2026-08-21T10:00:00Z", closesIssue: 41 }];
  const tasks = taskPipeline([closedNoPr, closedWithPr], prs)[0].tasks;
  assert.equal(tasks.find((t) => t.number === 40).stage, "closed");
  assert.equal(tasks.find((t) => t.number === 41).stage, "merged");
});

test("an `approved` label with NO verdict comment at all is warned about too", () => {
  // The stale-label trap has two shapes: a verdict against an old sha, and no verdict at all.
  // Both mean re-review. The second was reaching the coordinator lane but never the warnings.
  const pr = pull(1, "Task 1: A", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const w = warnings([pr], { 1: [] }, [], NOW);
  assert.ok(w.some((x) => /no verdict/i.test(x.message)), "expected a warning, got: " + JSON.stringify(w));
});

test("a reviewer QUOTING 'Ready for re-review' does not flag the PR as needing re-review", () => {
  // The protocol's re-review signal is the implementer posting that line. A review that quotes
  // it back — markdown blockquote — must not be mistaken for the signal itself.
  const pr = pull(1, "Task 1: A", ["approved"], { head: { sha: HEAD_SHA_APPROVED } });
  const comments = [
    approveComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z"),
    comment("> Ready for re-review @ abc1234\n\nAcknowledged, re-reviewed above.", { created_at: "2026-08-21T11:00:00Z" }),
  ];
  assert.equal(prNeedsReview(pr, comments), false);
});

// --- Human assignees (issue #124, re-scoped 2026-08-24) ---------------------------------------
// The lane advertised "next: #97" — a physical-phone spot check ASSIGNED TO GEORG. The
// all-open-milestones sweep is correct and is what agent-protocol.md prescribes as of 97fc3fd;
// the only structural exclusion is human assignment. A milestone-based restriction was tried
// here and rejected as too rigid: earlier-round leftovers and backlog items are grabbable.

test("implementerLane: a human-assigned issue is never a candidate (the #97 case)", () => {
  const drained = issue(93, "Task 2: Rate-limit /auth/login", ["task", "in-review"]);
  const georgs = issue(97, "Real-device spot check", ["task"], {
    milestone: MILESTONE_BACKLOG,
    assignees: [georg],
  });
  const lane = implementerLane([drained, georgs], []);
  assert.equal(lane.state, "idle");
  assert.equal(lane.next, null);
  assert.match(lane.note, /no unclaimed agent tasks/);
});

test("implementerLane: assignment beats issue order, not the other way round", () => {
  const georgs = issue(10, "Task 1: A", ["task"], { assignees: [georg] });
  const mine = issue(11, "Task 2: B", ["task"]);
  const lane = implementerLane([georgs, mine], []);
  assert.equal(lane.state, "next");
  assert.equal(lane.next.number, 11, "the lower-numbered issue is Georg's");
});

test("implementerLane: the legacy singular `assignee` field counts too", () => {
  const georgs = issue(10, "Task 1: A", ["task"], { assignee: georg, assignees: undefined });
  assert.equal(implementerLane([georgs], []).state, "idle");
});

test("implementerLane: a backlog task IS offered when unblocked and unassigned", () => {
  // Explicitly NOT a round milestone. The protocol has the implementer sweep every open
  // milestone, so a backlog item outranks a higher-numbered task in the current round.
  const backlog = issue(97, "Cap marker stroke widths", ["task"], { milestone: MILESTONE_BACKLOG });
  const current = issue(124, "Task 7: C", ["task"]);
  const lane = implementerLane([current, backlog], []);
  assert.equal(lane.state, "next");
  assert.equal(lane.next.number, 97, "backlog and earlier-round leftovers are grabbable");
});

test("implementerLane: an earlier round's leftover is still pickable during a later round", () => {
  const r2leftover = issue(80, "Task 8: R2 leftover", ["task"], { milestone: MILESTONE_R2 });
  const r3 = issue(93, "Task 2: R3", ["task"]);
  assert.equal(implementerLane([r3, r2leftover], []).next.number, 80);
});

test("taskPipeline: a human-assigned task reads 'human', not 'unclaimed'", () => {
  const backlog = issue(97, "Real-device spot check", ["task"], {
    milestone: MILESTONE_BACKLOG,
    assignees: [georg],
  });
  const t = taskPipeline([backlog], []).flatMap((g) => g.tasks).find((x) => x.number === 97);
  assert.equal(t.stage, "human", "'unclaimed' reads as work waiting for an agent; this is Georg's");
});

// --- Human lane (issue #129) -------------------------------------------------------------------
// The protocol has four actors; the dashboard had lanes for three. Everything that waits on a
// person belongs in one place: `needs-human` PRs (which the old "Waiting on Georg" panel already
// showed), `needs-human` ISSUES (invisible until now — the gap that motivated this), and issues
// with a human assignee (which #124 taught the other lanes to skip).

const numbersOf = (lane) => lane.entries.map((e) => `${e.kind}#${e.number}`);

test("humanLane: a needs-human PR is listed with that reason", () => {
  const pr = pull(1, "Task 1: A", ["approved", "needs-human"]);
  const lane = humanLane([], [pr]);
  assert.equal(lane.state, "working");
  assert.deepEqual(numbersOf(lane), ["pr#1"]);
  assert.deepEqual(lane.entries[0].reasons, ["needs-human"]);
});

test("humanLane: a needs-human ISSUE is listed — the gap this lane exists to close", () => {
  const i = issue(126, "Where does production live?", ["task", "needs-human"]);
  assert.deepEqual(numbersOf(humanLane([i], [])), ["issue#126"]);
});

test("humanLane: a human-assigned issue is listed with the assignee reason", () => {
  const i = issue(97, "Real-device spot check", ["task"], { assignees: [georg] });
  const lane = humanLane([i], []);
  assert.deepEqual(numbersOf(lane), ["issue#97"]);
  assert.deepEqual(lane.entries[0].reasons, ["assigned"]);
});

test("humanLane: an issue that qualifies twice appears once, carrying both reasons", () => {
  const i = issue(97, "Real-device spot check", ["task", "needs-human"], { assignees: [georg] });
  const lane = humanLane([i], []);
  assert.equal(lane.entries.length, 1, "labelled AND assigned is still one thing to look at");
  assert.deepEqual(lane.entries[0].reasons, ["needs-human", "assigned"]);
});

test("humanLane: all three sources at once, PRs before issues", () => {
  const pr = pull(128, "Task 121: C", ["needs-human"]);
  const labelled = issue(126, "Where does production live?", ["task", "needs-human"]);
  const assigned = issue(97, "Real-device spot check", ["task"], { assignees: [georg] });
  const lane = humanLane([labelled, assigned], [pr]);
  assert.deepEqual(numbersOf(lane), ["pr#128", "issue#97", "issue#126"],
    "PRs first — they block the merge queue — then issues by number");
});

test("humanLane: a PR needing Georg counts even without a 'Task N:' title", () => {
  // The other lanes filter to task PRs on purpose. This one must not: `needs-human` is an
  // explicit request for a person's attention, and a title convention should not hide it.
  const chore = pull(122, "Declare the xr-dashboard service", ["needs-human"]);
  assert.deepEqual(numbersOf(humanLane([], [chore])), ["pr#122"]);
});

test("humanLane: closed issues and PRs never appear", () => {
  const donePr = pull(1, "Task 1: A", ["needs-human"], { state: "closed" });
  const doneIssue = issue(126, "Old", ["task", "needs-human"], { state: "closed" });
  assert.equal(humanLane([doneIssue], [donePr]).entries.length, 0);
});

test("humanLane: the empty state is idle and says so", () => {
  const lane = humanLane([issue(10, "Task 1: A", ["task"])], [pull(1, "Task 1: A", ["approved"])]);
  assert.equal(lane.state, "idle");
  assert.deepEqual(lane.entries, []);
  assert.match(lane.note, /nothing waiting on Georg/i);
});

test("deriveState: the human lane replaces the separate waitingOnGeorg list", () => {
  const state = deriveState({
    issues: [issue(97, "Spot check", ["task"], { assignees: [georg] })],
    prs: [pull(1, "Task 1: A", ["approved", "needs-human"])],
    now: NOW,
  });
  assert.deepEqual(state.lanes.human.entries.map((e) => e.number), [1, 97]);
  assert.equal(state.waitingOnGeorg, undefined, "one place, not two");
});

// --- Human lane sees non-task escalations (issue #131) -----------------------------------------
// The lane already ignores the `Task N:` TITLE convention, on the principle that an escalation
// must not be hidden by a convention. The `task` LABEL is the same argument, and the code still
// filtered on it: `needs-human` on a question, a bug report or an epic was silently invisible.

test("humanLane: a needs-human issue WITHOUT the task label still surfaces", () => {
  const question = issue(999, "A question that needs Georg", ["question", "needs-human"], { milestone: null });
  assert.deepEqual(numbersOf(humanLane([question], [])), ["issue#999"]);
});

test("humanLane: a non-task issue that is merely ASSIGNED does not surface", () => {
  // Deliberately asymmetric. A `needs-human` label is an escalation; an assignee on some ordinary
  // non-task issue is just ordinary human work, and sweeping every assigned issue in the repo
  // into the lane would bury the signal the lane exists to carry.
  const assigned = issue(998, "Someone's ordinary issue", ["question"], { assignees: [georg] });
  assert.deepEqual(numbersOf(humanLane([assigned], [])), []);
});

test("humanLane: an assigned TASK issue still surfaces, as before", () => {
  const t = issue(97, "Real-device spot check", ["task"], { assignees: [georg] });
  assert.deepEqual(numbersOf(humanLane([t], [])), ["issue#97"]);
});

test("humanLane: a needs-human task issue is not listed twice by the widened source", () => {
  const both = issue(126, "Where does production live?", ["task", "needs-human"]);
  const lane = humanLane([both], []);
  assert.equal(lane.entries.length, 1);
  assert.deepEqual(lane.entries[0].reasons, ["needs-human"]);
});

test("humanLane: a closed non-task needs-human issue stays out", () => {
  const done = issue(999, "Answered", ["question", "needs-human"], { state: "closed" });
  assert.deepEqual(numbersOf(humanLane([done], [])), []);
});

// --- Implementer lane exclusions and rework (issue #133) ---------------------------------------
// Protocol §implementer.2 grew two more exclusions (`needs-human` in acfabe1, `draft` in a7a8e6d)
// and §implementer.7 makes rework implementer work. The lane mirrored none of them, so it offered
// #126 — an issue whose body says "no agent can answer these" — as the next pick.

test("implementerLane: a needs-human issue is never the next pick", () => {
  const escalated = issue(126, "Where does production live?", ["task", "needs-human"]);
  const lane = implementerLane([escalated], []);
  assert.equal(lane.state, "idle", "it belongs to the human lane, not this one");
});

test("implementerLane: a draft issue is never the next pick, and dropping the label frees it", () => {
  const drafted = issue(133, "Spec still settling", ["task", "draft"]);
  assert.equal(implementerLane([drafted], []).state, "idle");

  const settled = { ...drafted, labels: drafted.labels.filter((l) => l.name !== "draft") };
  const lane = implementerLane([settled], []);
  assert.equal(lane.state, "next", "removing the label is the only change needed");
  assert.equal(lane.next.number, 133);
});

test("taskPipeline: a draft task is badged `draft`, distinct from `human`", () => {
  const drafted = issue(133, "Spec still settling", ["task", "draft"]);
  const t = taskPipeline([drafted], []).flatMap((g) => g.tasks).find((x) => x.number === 133);
  assert.equal(t.stage, "draft");
});

test("implementerLane: a changes-requested PR still leads the lane's state", () => {
  // §implementer.7: rework is implementer work, and arguably its highest-priority kind — a human
  // is waiting on it, where an unclaimed issue is waiting on nobody. #133's ORDERING survives
  // #173 unchanged; what #173 removed is the suppression of everything below it (see the
  // multi-implementer block).
  const pr = pull(1, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const free = issue(10, "Task 1: A", ["task"]);
  const lane = implementerLane([free], [pr], { 1: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))] });
  assert.equal(lane.state, "rework");
  assert.deepEqual(lane.clones.flatMap((c) => c.prs.map((p) => p.number)), [1]);
});

// --- Rework and the claimed issue coexist (issue #137) ------------------------------------------
// #133 made rework outrank everything, which also stopped the lane from naming the branch the
// implementer is actually on. Priority is right and stays; suppressing the claimed issue was the
// accident. Only a CLAIMED issue rides along — an unclaimed pick is genuinely outranked (above).

test("implementerLane: rework carries the claimed issue alongside it", () => {
  const pr = pull(700, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const claimed = issue(800, "Task 2: B", ["task", "in-progress"]);
  const lane = implementerLane([claimed], [pr], { 700: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))] });
  assert.equal(lane.state, "rework", "priority ordering from #133 does not move");
  assert.deepEqual(lane.clones.flatMap((c) => c.prs.map((p) => p.number)), [700]);
  assert.deepEqual(lane.clones.flatMap((c) => c.issues.map((i) => i.number)), [800],
    "the branch the implementer is on stays visible");
});

test("implementerLane: once 'Ready for re-review' lands, the PR leaves the lane", () => {
  const pr = pull(1, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const free = issue(10, "Task 1: A", ["task"]);
  const comments = [
    changesComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z"),
    readyComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T11:00:00Z"),
  ];
  const lane = implementerLane([free], [pr], { 1: comments });
  assert.equal(lane.state, "next", "the ball is back with the reviewer");
  assert.equal(lane.next.number, 10);
});

// --- awaitingRework() vs warnings(): a DELIBERATE divergence (issue #138) -----------------------
// These two answer what looks like the same question and answer it differently, on purpose. The
// pair below is the whole argument, and either test fails the moment someone routes `warnings()`
// through `awaitingRework` "to remove the duplication". See the comment on `awaitingRework`.

test("awaitingRework fires where warnings() is silent: label cleared, no reply yet", () => {
  // §implementer.7 caught mid-step — the implementer removes the label, THEN pushes, THEN
  // comments. The verdict still stands, so the lane must still show the PR; the label is
  // already truthful, so there is nothing for the label-drift warning to complain about.
  const pr = pull(700, "Task 1: A", [], { head: { sha: HEAD_SHA_APPROVED } });
  const comments = [changesComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z")];

  assert.equal(awaitingRework(pr, comments), true, "latest verdict is still Changes requested");
  assert.deepEqual(warnings([pr], { 700: comments }, [], NOW), [],
    "no label drift here — warnings() is right to stay quiet");
});

test("warnings() fires where awaitingRework is false: stale label over a later Approve", () => {
  // The label-drift shape the warnings panel exists to catch. The ball is with the coordinator,
  // not the implementer, so the lane is right to stay quiet — but the lying label still needs
  // saying out loud, and it is the higher-severity of the two outputs.
  const pr = pull(701, "Task 2: B", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED } });
  const comments = [
    changesComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T10:00:00Z"),
    approveComment(HEAD_SHA_APPROVED.slice(0, 7), "2026-08-21T12:00:00Z"),
  ];

  assert.equal(awaitingRework(pr, comments), false, "the latest verdict is Approve");
  const messages = warnings([pr], { 701: comments }, [], NOW).map((w) => w.message);
  assert.ok(messages.some((m) => /#701 has changes requested with no implementer response/.test(m)),
    "collapsing these two predicates would silently drop this warning");
});

// --- Multi-blocker "Blocked by" clauses (issue #173, part 1) ------------------------------------
// `BLOCKED_BY.exec` returned the FIRST reference only, so #163 — "Blocked by #162 … AND by #148 …"
// — went pickable the moment #162 got a PR, while #148 was still unmerged with nothing open.

test("implementerLane: every issue in a multi-blocker clause must be satisfied (the #163 case)", () => {
  const blocked = issue(163, "Task 5: E", ["task"], { body: MULTI_BLOCKER_BODY });
  const satisfied = issue(162, "Task 4: D", ["task", "in-review"]);
  // Georg's, so it cannot be picked in #163's place and the assertion below is unambiguous —
  // still open with no PR, so it is very much an unsatisfied blocker.
  const unsatisfied = issue(148, "Task 6: F", ["task"], { assignees: [georg] });
  const prs = [{ ...pull(50, "Task 4: D", []), closesIssue: 162 }];

  const lane = implementerLane([blocked, satisfied, unsatisfied], prs);
  assert.equal(lane.next, null, "#148 is open with no PR — #163 is not implementable yet");
});

test("implementerLane: a multi-blocker issue is pickable once ALL its blockers are satisfied", () => {
  const blocked = issue(163, "Task 5: E", ["task"], { body: MULTI_BLOCKER_BODY });
  const satisfied = issue(162, "Task 4: D", ["task", "in-review"]);
  const closed = issue(148, "Task 6: F", ["task"], { state: "closed" });
  const prs = [{ ...pull(50, "Task 4: D", []), closesIssue: 162 }];

  const lane = implementerLane([blocked, satisfied, closed], prs);
  assert.equal(lane.next?.number, 163);
});

test("implementerLane: a Blocked-by clause ends at its sentence, not at the next issue link", () => {
  // The trailing "Part of #900." must not be read as a third blocker.
  const blocked = issue(20, "Task 2: B", ["task"], { body: "Blocked by #10. Part of #900." });
  const open = issue(900, "Epic", ["task"]);
  const closed = issue(10, "Task 1: A", ["task"], { state: "closed" });

  const lane = implementerLane([blocked, closed, open], []);
  assert.equal(lane.next?.number, 20, "#900 is context, not a blocker");
});

// --- The lane models a FLEET of implementers (issue #173, part 2) -------------------------------
// Since 2e0c5d0 several implementer clones run concurrently. Claims are per-clone, rework belongs
// to the claiming clone only, and a second clone picks fresh work while the first reworks.

test("implementerLane: every claimed issue is returned, not only the lowest", () => {
  const a = issue(10, "Task 1: A", ["task", "in-progress"]);
  const b = issue(11, "Task 2: B", ["task", "in-progress"]);
  const commentsByIssue = {
    10: [claimComment("xr-agent-2", "r5-task-10-a")],
    11: [claimComment("xr-agent-3", "r5-task-11-b")],
  };
  const lane = implementerLane([a, b], [], {}, commentsByIssue);

  assert.equal(lane.state, "working");
  assert.deepEqual(lane.clones.map((c) => c.clone), ["xr-agent-2", "xr-agent-3"]);
  assert.deepEqual(lane.clones.flatMap((c) => c.issues.map((i) => i.number)), [10, 11]);
});

test("implementerLane: an in-progress issue with no parseable claim reads 'unattributed'", () => {
  const orphan = issue(10, "Task 1: A", ["task", "in-progress"]);
  const lane = implementerLane([orphan], [], {}, { 10: [comment("just some chatter")] });

  assert.deepEqual(lane.clones.map((c) => c.clone), [null]);
  assert.equal(lane.clones[0].issues[0].number, 10, "shown as unattributed, never guessed");
});

test("implementerLane: on a claim race the EARLIER comment owns the issue", () => {
  // Protocol §implementer.4: comment timestamps are the tie-break, and the earlier claim wins.
  const contested = issue(10, "Task 1: A", ["task", "in-progress"]);
  const commentsByIssue = {
    10: [
      claimComment("xr-agent-3", "r5-task-10-a", "2026-08-21T12:05:00Z"),
      claimComment("xr-agent-2", "r5-task-10-a", "2026-08-21T12:00:00Z"),
    ],
  };
  const lane = implementerLane([contested], [], {}, commentsByIssue);
  assert.deepEqual(lane.clones.map((c) => c.clone), ["xr-agent-2"]);
});

test("implementerLane: rework no longer suppresses the pick — a second clone takes it", () => {
  const pr = pull(700, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED }, closesIssue: 10 });
  const claimed = issue(10, "Task 1: A", ["task", "in-review"]);
  const free = issue(11, "Task 2: B", ["task"]);
  const lane = implementerLane(
    [claimed, free],
    [pr],
    { 700: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))] },
    { 10: [claimComment("xr-agent-2", "r5-task-10-a")] },
  );

  assert.equal(lane.state, "rework");
  assert.deepEqual(lane.clones.map((c) => c.clone), ["xr-agent-2"]);
  assert.deepEqual(lane.clones[0].prs.map((p) => p.number), [700]);
  assert.equal(lane.next?.number, 11, "the pick is what ANOTHER clone would take");
});

test("implementerLane: rework is attributed to the clone that claimed the PR's issue", () => {
  const prA = pull(700, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED }, closesIssue: 10 });
  const prB = pull(701, "Task 2: B", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED }, closesIssue: 11 });
  const lane = implementerLane(
    [issue(10, "Task 1: A", ["task", "in-review"]), issue(11, "Task 2: B", ["task", "in-review"])],
    [prA, prB],
    {
      700: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))],
      701: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))],
    },
    {
      10: [claimComment("xr-agent-2", "r5-task-10-a")],
      11: [claimComment("xr-agent-3", "r5-task-11-b")],
    },
  );

  assert.deepEqual(
    lane.clones.map((c) => [c.clone, c.prs.map((p) => p.number)]),
    [["xr-agent-2", [700]], ["xr-agent-3", [701]]],
  );
});

test("implementerLane: one clone is the degenerate case — a single group, claim and rework together", () => {
  const pr = pull(700, "Task 1: A", ["changes-requested"], { head: { sha: HEAD_SHA_APPROVED }, closesIssue: 10 });
  const lane = implementerLane(
    [issue(10, "Task 1: A", ["task", "in-review"]), issue(11, "Task 2: B", ["task", "in-progress"])],
    [pr],
    { 700: [changesComment(HEAD_SHA_APPROVED.slice(0, 7))] },
    {
      10: [claimComment("xr-agent-2", "r5-task-10-a")],
      11: [claimComment("xr-agent-2", "r5-task-11-b")],
    },
  );

  assert.equal(lane.clones.length, 1);
  assert.equal(lane.clones[0].clone, "xr-agent-2");
  assert.deepEqual(lane.clones[0].issues.map((i) => i.number), [11]);
  assert.deepEqual(lane.clones[0].prs.map((p) => p.number), [700]);
});

test("implementerLane: an unattributed group sorts last, after every named clone", () => {
  const lane = implementerLane(
    [issue(10, "Task 1: A", ["task", "in-progress"]), issue(11, "Task 2: B", ["task", "in-progress"])],
    [],
    {},
    { 11: [claimComment("xr-agent-2", "r5-task-11-b")] },
  );
  assert.deepEqual(lane.clones.map((c) => c.clone), ["xr-agent-2", null]);
});

test("implementerLane: the branch each clone is on is carried, so the lane can name it", () => {
  const lane = implementerLane(
    [issue(10, "Task 1: A", ["task", "in-progress"])],
    [],
    {},
    { 10: [claimComment("xr-agent-2", "r5-task-10-a")] },
  );
  // On the claim, not the group: one clone can hold several issues, each with its own branch.
  assert.equal(lane.clones[0].issues[0].branch, "r5-task-10-a");
});

test("deriveState: threads commentsByIssue through to the implementer lane", () => {
  const s = deriveState({
    issues: [issue(10, "Task 1: A", ["task", "in-progress"])],
    prs: [],
    commentsByIssue: { 10: [claimComment("xr-agent-2", "r5-task-10-a")] },
    now: NOW,
  });
  assert.deepEqual(s.lanes.implementer.clones.map((c) => c.clone), ["xr-agent-2"]);
});

/**
 * Playtester lane (issue #181). Driven entirely by the protocol's own signals: an open
 * `feedback`+`draft` issue IS the running session, the newest non-draft `Playtest …` issue is the
 * last session, and open non-draft `feedback` issues are the coordinator's triage queue.
 */
const feedback = (number, title, labels, extra = {}) =>
  issue(number, title, labels, { milestone: null, created_at: "2026-08-21T13:30:00Z", ...extra });

test("playtesterLane: an open feedback+draft issue is a running session", () => {
  const running = feedback(200, "Playtest 2026-08-21 — fresh eyes lens (running)", ["feedback", "draft"]);
  const lane = playtesterLane([running], NOW);
  assert.equal(lane.state, "working");
  assert.equal(lane.running.number, 200);
  // "playtest running since <created_at>" — the timestamp must ride along for the renderer.
  assert.equal(lane.running.since, "2026-08-21T13:30:00Z");
});

test("playtesterLane: a draft older than 2h reads as a crashed session", () => {
  const stale = feedback(200, "Playtest 2026-08-21 — veteran lens (running)", ["feedback", "draft"],
    { created_at: "2026-08-21T10:00:00Z" });
  const lane = playtesterLane([stale], NOW);
  assert.equal(lane.state, "stale");
  assert.match(lane.note, /stale/);
});

test("playtesterLane: open non-draft feedback issues are the untriaged queue", () => {
  const lane = playtesterLane([
    feedback(201, "Playtest 2026-08-21 — fresh eyes lens (ticks 10–14)", ["feedback"]),
    feedback(202, "Bug: drawer eats the first tap", ["feedback"]),
  ], NOW);
  assert.equal(lane.state, "idle");
  assert.deepEqual(lane.untriaged.map((i) => i.number), [201, 202]);
});

test("playtesterLane: all feedback closed means all triaged", () => {
  const lane = playtesterLane([
    feedback(201, "Playtest 2026-08-21 — fresh eyes lens (ticks 10–14)", ["feedback"], { state: "closed" }),
  ], NOW);
  assert.deepEqual(lane.untriaged, []);
  assert.match(lane.note, /triaged/);
});

test("playtesterLane: last session is the newest non-draft Playtest issue, open or closed", () => {
  const lane = playtesterLane([
    feedback(190, "Playtest 2026-08-20 — mobile lens (ticks 1–5)", ["feedback"],
      { state: "closed", created_at: "2026-08-20T10:00:00Z" }),
    feedback(201, "Playtest 2026-08-21 — fresh eyes lens (ticks 10–14)", ["feedback"],
      { state: "closed", created_at: "2026-08-21T10:00:00Z" }),
    // A bug issue shares the label but is not a session report; it must not read as one.
    feedback(202, "Bug: drawer eats the first tap", ["feedback"], { created_at: "2026-08-21T13:00:00Z" }),
    // A running draft is not a finished session either.
    feedback(203, "Playtest 2026-08-21 — veteran lens (running)", ["feedback", "draft"]),
  ], NOW);
  assert.equal(lane.lastSession.number, 201);
  assert.equal(lane.lastSession.state, "closed");
});

test("playtesterLane: no feedback issues at all renders an idle lane, not an empty box", () => {
  const lane = playtesterLane([issue(10, "Task 1: A", ["task"])], NOW);
  assert.deepEqual(lane, { state: "idle", running: null, lastSession: null, untriaged: [], note: lane.note });
  assert.equal(typeof lane.note, "string");
});

test("warnings: a feedback draft older than 2h emits a stale-session warning", () => {
  const stale = feedback(200, "Playtest 2026-08-21 — veteran lens (running)", ["feedback", "draft"],
    { created_at: "2026-08-21T10:00:00Z" });
  const out = warnings([], {}, [stale], NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, "medium");
  assert.match(out[0].message, /#200/);
  assert.match(out[0].message, /playtest/i);
});

test("warnings: a fresh feedback draft emits nothing", () => {
  const fresh = feedback(200, "Playtest 2026-08-21 — veteran lens (running)", ["feedback", "draft"]);
  assert.deepEqual(warnings([], {}, [fresh], NOW), []);
});

test("humanLane: a plain feedback issue does NOT enter the human lane", () => {
  // Pinned per issue #181: feedback is the coordinator's triage queue, not Georg's — only an
  // explicit needs-human escalation (e.g. a reseed proposal) puts it in front of a person.
  const plain = feedback(202, "Bug: drawer eats the first tap", ["feedback"]);
  assert.deepEqual(humanLane([plain], []).entries, []);
});

test("humanLane: feedback + needs-human (a reseed proposal) still reaches Georg", () => {
  const reseed = feedback(204, "World stalemate — propose reseed", ["feedback", "needs-human"]);
  const lane = humanLane([reseed], []);
  assert.deepEqual(lane.entries.map((e) => e.number), [204]);
});

test("implementerLane: a feedback issue is never a candidate — no task label, no pick", () => {
  const lane = implementerLane([feedback(202, "Bug: drawer eats the first tap", ["feedback"])], []);
  assert.equal(lane.next, null);
  assert.equal(lane.state, "idle");
});

test("deriveState: includes the playtester lane", () => {
  const s = deriveState({ issues: [], prs: [], now: NOW });
  assert.equal(s.lanes.playtester.state, "idle");
});
