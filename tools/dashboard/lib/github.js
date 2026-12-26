/**
 * Thin GitHub REST client: built-in `fetch`, no dependencies. Everything here is I/O only —
 * all interpretation lives in derive.js so it can be tested without a token or a network.
 */

const API = "https://api.github.com";

/** RFC 5988 `Link` header: the `rel="next"` URL, or null on the last page. */
export function nextPageUrl(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (m) return m[1];
  }
  return null;
}

async function get(path, token) {
  const res = await fetch(`${API}${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "xr-agent-dashboard",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub ${res.status} ${res.statusText} for ${path}`);
  }
  return { body: await res.json(), next: nextPageUrl(res.headers.get("link")) };
}

/**
 * Follows `Link: rel="next"` to the end of a list.
 *
 * Without this, a repo that outgrows one page silently drops its OLDEST merged PRs from
 * `linkPrs`, and every task those PRs shipped quietly reverts to reading "closed" instead of
 * "merged" — reintroducing a bug this dashboard was already fixed for, by a different door and
 * with no error to notice. `MAX_PAGES` bounds the poll so a pathological repo cannot make one
 * cycle unbounded; hitting it is reported rather than swallowed.
 */
const MAX_PAGES = 10;

async function getAll(path, token) {
  const out = [];
  let url = `${API}${path}`;
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const res = await fetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "xr-agent-dashboard",
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} ${res.statusText} for ${url}`);
    out.push(...(await res.json()));
    url = nextPageUrl(res.headers.get("link"));
    if (url && page === MAX_PAGES - 1) {
      console.warn(`[github] stopped at ${MAX_PAGES} pages for ${path}; older items are not loaded`);
    }
  }
  return out;
}

/** `Closes #N` in a PR body is how this repo links a PR to its task issue. */
const CLOSES = /\bCloses\s+#(\d+)/i;

/** The two labels that mean a task issue is claimed by some clone and still moving. */
const IN_FLIGHT = new Set(["in-progress", "in-review"]);

/**
 * One poll: task issues (across every open milestone — several rounds can be live at once), the
 * open `needs-human` issues the human lane must show whether or not they are tasks, open PRs, the
 * comments on each PR so a verdict can be read, and the comments on each in-flight task issue so
 * a claim can be attributed to a clone.
 *
 * Cost is 4 + (open PRs) + (in-flight task issues) requests per poll. Both of those track work
 * actually moving, not the size of the repo; at the default 60s cadence and a handful of each
 * that is a few hundred requests an hour, comfortably inside the 5000/h token limit.
 */
export async function fetchSnapshot({ token, repo }) {
  // Closed PRs are fetched too, but ONLY so the pipeline can link a shipped task to the PR that
  // shipped it: a merged PR is closed by definition, so an open-only fetch can never resolve
  // that link and every merged task would render as a bare "closed".
  // `needs-human` is a SEPARATE request on purpose: GitHub's `labels` filter is an AND, so
  // `labels=task,needs-human` would match only issues carrying both. Without this query an
  // escalation on a non-task issue never reaches derive.js, and the human lane's rule for them is
  // inert — a silent wrong answer rather than an error.
  // `feedback` is a third separate request for the same AND-filter reason, and state=all on
  // purpose: triage CLOSES feedback issues, so the playtester lane's "last session" is nearly
  // always a closed one — an open-only fetch would blank that row forever.
  const [taskIssuesRaw, humanIssuesRaw, feedbackIssuesRaw, prsRaw] = await Promise.all([
    getAll(`/repos/${repo}/issues?state=all&labels=task&per_page=100`, token),
    getAll(`/repos/${repo}/issues?state=open&labels=needs-human&per_page=100`, token),
    getAll(`/repos/${repo}/issues?state=all&labels=feedback&per_page=100`, token),
    getAll(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`, token),
  ]);

  // The issues endpoint returns PRs too; `pull_request` is how they are told apart. The issue
  // queries overlap whenever a task is escalated, so dedupe by number rather than assume disjoint.
  const byNumber = new Map();
  for (const i of [...taskIssuesRaw, ...humanIssuesRaw, ...feedbackIssuesRaw]) {
    if (i.pull_request || byNumber.has(i.number)) continue;
    byNumber.set(i.number, i);
  }
  const issues = [...byNumber.values()];

  const allPrs = prsRaw.map((p) => {
    const m = CLOSES.exec(p.body ?? "");
    return { ...p, closesIssue: m ? Number(m[1]) : null };
  });
  const prs = allPrs.filter((p) => p.state === "open");

  // Comments are only needed for OPEN PRs — verdicts on merged ones no longer decide anything,
  // and fetching them all would be the one thing here that could grow the poll cost unbounded.
  const commentsByPr = {};

  // Issue comments carry the claim — `Implementing — <clone>, branch <branch>` — which is the only
  // record of WHICH clone owns a piece of work, since every agent shares one GitHub account
  // (issue #173). Scoped to open task issues that are in flight, and no further: `in-progress` is
  // a live claim, and `in-review` is where that same claim sits once its PR is open, which is
  // exactly when a rework PR needs its owning clone named. Unclaimed and closed issues are
  // skipped, so the cost tracks work in flight rather than the size of the backlog.
  const commentsByIssue = {};
  const inFlight = issues.filter(
    (i) => i.state === "open" && (i.labels ?? []).some((l) => IN_FLIGHT.has(typeof l === "string" ? l : l.name)),
  );

  await Promise.all([
    ...prs.map(async (p) => {
      commentsByPr[p.number] = await getAll(`/repos/${repo}/issues/${p.number}/comments?per_page=100`, token);
    }),
    ...inFlight.map(async (i) => {
      commentsByIssue[i.number] = await getAll(`/repos/${repo}/issues/${i.number}/comments?per_page=100`, token);
    }),
  ]);

  return { issues, prs, linkPrs: allPrs, commentsByPr, commentsByIssue };
}
