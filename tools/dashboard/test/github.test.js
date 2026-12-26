import test from "node:test";
import assert from "node:assert/strict";
import { fetchSnapshot } from "../lib/github.js";

/**
 * derive.js is exercised against fixtures, which can be made to say anything. This covers the one
 * thing they cannot: which data actually reaches it. Both bugs this dashboard has shipped were of
 * that shape — the pipeline pulling in every historical milestone, and merged PRs being invisible
 * to an open-only fetch — and both were silent wrong answers rather than errors.
 */
function stubFetch(routes, seen = []) {
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    const key = Object.keys(routes).find((k) => String(url).includes(k));
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => (key ? routes[key] : []),
      headers: { get: () => null },
    };
  };
}

const originalFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = originalFetch; });

const TASK = { number: 93, title: "Task 2: X", labels: [{ name: "task" }], state: "open" };

test("fetchSnapshot: the issues endpoint's PR entries are filtered out of `issues`", () => {
  // /issues returns pull requests too. Left in, every PR would appear in the pipeline as a task
  // issue of the same number and the lanes would offer PRs as implementable work.
  const prEntry = { number: 120, title: "Task 5: Y", labels: [{ name: "task" }], pull_request: { url: "x" } };
  stubFetch({ "/issues": [TASK, prEntry], "/pulls": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.issues.map((i) => i.number), [93]);
  });
});

test("fetchSnapshot: closed PRs are kept in linkPrs but out of the lanes' `prs`", () => {
  // A merged PR is closed by definition, so without linkPrs nothing that shipped can read as
  // "merged" in the pipeline — while the lanes must only ever see open PRs.
  const open = { number: 125, title: "Task 7: Z", state: "open", labels: [], body: "Closes #124" };
  const merged = { number: 120, title: "Task 5: Y", state: "closed", labels: [], body: "Closes #119", merged_at: "2026-08-24T10:00:00Z" };
  stubFetch({ "/issues": [], "/pulls": [open, merged], "/comments": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.prs.map((p) => p.number), [125]);
    assert.deepEqual(snap.linkPrs.map((p) => p.number).sort(), [120, 125]);
    assert.equal(snap.linkPrs.find((p) => p.number === 120).closesIssue, 119);
  });
});

test("fetchSnapshot: needs-human issues are fetched even when they carry no `task` label", () => {
  // A separate request on purpose: GitHub's `labels` filter is an AND, so `labels=task,needs-human`
  // matches only issues carrying BOTH and would return nothing useful. Without this query the
  // human lane's widened rule is inert — the issue never reaches derive.js to be selected.
  const task = { number: 93, title: "Task 2: X", labels: [{ name: "task" }], state: "open" };
  const question = { number: 999, title: "A question", labels: [{ name: "question" }, { name: "needs-human" }], state: "open" };
  stubFetch({ "labels=task": [task], "labels=needs-human": [question], "/pulls": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.issues.map((i) => i.number).sort((a, b) => a - b), [93, 999]);
  });
});

test("fetchSnapshot: an issue matching both queries is returned once", () => {
  const both = { number: 126, title: "Prod?", labels: [{ name: "task" }, { name: "needs-human" }], state: "open" };
  stubFetch({ "labels=task": [both], "labels=needs-human": [both], "/pulls": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.equal(snap.issues.filter((i) => i.number === 126).length, 1);
  });
});

test("fetchSnapshot: PRs returned by the needs-human query are filtered out of `issues`", () => {
  // Observed live: /issues?labels=needs-human returns PR #130 alongside issue #126, because the
  // issues endpoint includes pull requests. Left in, a needs-human PR would appear in the human
  // lane twice — once from the PR source and once as a bogus "issue".
  const prEntry = { number: 130, title: "Task 129: Z", labels: [{ name: "needs-human" }], state: "open", pull_request: { url: "x" } };
  const real = { number: 126, title: "Prod?", labels: [{ name: "task" }, { name: "needs-human" }], state: "open" };
  stubFetch({ "labels=task": [real], "labels=needs-human": [real, prEntry], "/pulls": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.issues.map((i) => i.number), [126]);
  });
});

/**
 * Claim comments (issue #173). The implementer lane attributes work to a clone by reading
 * `Implementing — <clone>` off the issue, so those comments have to actually reach derive.js —
 * exactly the class of "silent wrong answer" this file exists to cover.
 */
const CLAIM = { body: "Implementing — xr-agent-2, branch r5-task-93-x", created_at: "2026-08-26T10:00:00Z" };

test("fetchSnapshot: comments are fetched for task issues that are in flight", () => {
  // Both states, deliberately: `in-progress` is a live claim, and `in-review` is the state a
  // claimed issue moves to when its PR opens — which is precisely when a rework PR needs its
  // owning clone named.
  const claimed = { number: 93, title: "Task 2: X", labels: [{ name: "task" }, { name: "in-progress" }], state: "open" };
  const inReview = { number: 94, title: "Task 3: Y", labels: [{ name: "task" }, { name: "in-review" }], state: "open" };
  stubFetch({ "/issues/93/comments": [CLAIM], "/issues/94/comments": [CLAIM], "labels=task": [claimed, inReview], "/pulls": [] });
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(Object.keys(snap.commentsByIssue).sort(), ["93", "94"]);
    assert.equal(snap.commentsByIssue[93][0].body, CLAIM.body);
  });
});

test("fetchSnapshot: unclaimed and closed task issues cost no comment request", () => {
  // The bound. Comments are per-issue requests, so sweeping every task issue in the repo would
  // make one poll grow with the backlog rather than with the work in flight.
  const unclaimed = { number: 93, title: "Task 2: X", labels: [{ name: "task" }], state: "open" };
  const done = { number: 92, title: "Task 1: W", labels: [{ name: "task" }, { name: "in-review" }], state: "closed" };
  const fetched = [];
  stubFetch({ "labels=task": [unclaimed, done], "/pulls": [] }, fetched);
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.commentsByIssue, {});
    assert.deepEqual(fetched.filter((u) => /\/issues\/\d+\/comments/.test(u)), []);
  });
});

test("fetchSnapshot: feedback issues are fetched, closed ones included", () => {
  // The playtester lane's whole input (issue #181). A separate query for the same reason as
  // needs-human: GitHub's `labels` filter is an AND. And state=all, because triage CLOSES
  // feedback issues — the last finished session is nearly always a closed one, so an open-only
  // fetch would blank the "last session" row forever.
  const openFb = { number: 200, title: "Playtest 2026-08-27 — fresh eyes lens (running)", labels: [{ name: "feedback" }, { name: "draft" }], state: "open" };
  const closedFb = { number: 190, title: "Playtest 2026-08-26 — mobile lens (ticks 1–5)", labels: [{ name: "feedback" }], state: "closed" };
  const fetched = [];
  stubFetch({ "labels=task": [TASK], "labels=feedback": [openFb, closedFb], "/pulls": [] }, fetched);
  return fetchSnapshot({ token: "t", repo: "o/r" }).then((snap) => {
    assert.deepEqual(snap.issues.map((i) => i.number).sort((a, b) => a - b), [93, 190, 200]);
    const q = fetched.find((u) => u.includes("labels=feedback"));
    assert.match(q, /state=all/);
  });
});

test("fetchSnapshot: feedback issues cost no comment request", () => {
  // The in-flight comment fetch is keyed on in-progress/in-review, which feedback never carries;
  // pinned so widening the issue fetch cannot quietly widen the per-poll request count too.
  const openFb = { number: 200, title: "Playtest — running", labels: [{ name: "feedback" }, { name: "draft" }], state: "open" };
  const fetched = [];
  stubFetch({ "labels=feedback": [openFb], "/pulls": [] }, fetched);
  return fetchSnapshot({ token: "t", repo: "o/r" }).then(() => {
    assert.deepEqual(fetched.filter((u) => /\/issues\/\d+\/comments/.test(u)), []);
  });
});
