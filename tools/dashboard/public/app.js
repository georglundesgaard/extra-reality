/** Renders /api/state. No framework, no build step — the page is served as-is. */

const REFRESH_MS = 30_000;
let repo = "georglundesgaard/extra-reality";

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const issueLink = (n, text) => `<a href="https://github.com/${repo}/issues/${n}" target="_blank" rel="noopener">${esc(text ?? "#" + n)}</a>`;
const prLink = (n, text) => `<a href="https://github.com/${repo}/pull/${n}" target="_blank" rel="noopener">${esc(text ?? "#" + n)}</a>`;

function ago(iso) {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

function renderLane(node, lane, kind) {
  const body = node.querySelector(".lane-body");
  if (kind === "implementer") {
    // Several clones run at once (#173), so the lane is a list of who-is-on-what plus one free
    // pick, not a single state. The degenerate case still matters: with one clone and nothing
    // else in flight this renders what it always did, so the common view does not get noisier to
    // buy the multi-clone one.
    const clones = lane.clones ?? [];
    const head = `<div class="state ${esc(lane.state)}">${esc(lane.state)}</div>`;

    const groups = clones.map((c) => {
      // The clone's name is a heading only when there is more than one owner to tell apart;
      // "unattributed" is always spelled out, because a claim nobody can be matched to is the
      // thing a reader most needs to notice.
      const named = clones.length > 1 || c.clone === null;
      const label = named
        ? `<div class="clone">${c.clone === null ? "unattributed claim" : esc(c.clone)}</div>`
        : "";
      // PRs first, keeping #133's priority visible; the claim reads as a subordinate row (#137).
      const prRows = c.prs.map((p) =>
        `<div class="row">${prLink(p.number, `#${p.number} ${p.title}`)}</div>`).join("");
      const issueRows = c.issues.map((i) => {
        const link = issueLink(i.number, `#${i.number} ${i.title}`);
        // Nested, like the coordinator lane's blockers: as a sibling flex item a long branch name
        // becomes a second column and shreds the row.
        const branch = i.branch ? `<div class="branch">${esc(i.branch)}</div>` : "";
        return prRows
          ? `<div class="row small muted"><div>claimed: ${link}${branch}</div></div>`
          : `<div class="row"><div>${link}${branch}</div></div>`;
      }).join("");
      return `${label}${prRows}${issueRows}`;
    }).join("");

    // Rework no longer hides the pick: §implementer.7 binds the CLAIMING clone to its review, and
    // this row is what any OTHER clone would take next.
    //
    // The labelled variant nests, for the same reason `.branch` above does: `.row` is
    // `display: flex`, so a bare "next pick:" text node beside the `<a>` is a flex ITEM, not a
    // prefix. It shrinks against a long issue title and wraps to two squeezed lines. Anything
    // that puts more than one node in a `.row` needs the wrapper.
    const nextRow = lane.next
      ? clones.length
        ? `<div class="row small"><div>next pick: ${issueLink(lane.next.number, `#${lane.next.number} ${lane.next.title}`)}</div></div>`
        : `<div class="row">${issueLink(lane.next.number, `#${lane.next.number} ${lane.next.title}`)}</div>`
      : "";

    body.innerHTML = `${head}${groups}${nextRow}<div class="small muted">${esc(lane.note)}</div>`;
    return;
  }
  if (kind === "human") {
    body.innerHTML = lane.entries.length
      ? lane.entries.map((e) => {
          const link = e.kind === "pr" ? prLink : issueLink;
          return `<div class="row"><div>${link(e.number, `#${e.number} ${e.title}`)}` +
            `<div class="reasons">${e.reasons.map(esc).join(" · ")}</div></div></div>`;
        }).join("")
      // Deliberately not the muted "idle" treatment the agent lanes get: an empty queue here is
      // good news about the human's day, not an idle worker.
      : `<div class="empty">${esc(lane.note)}</div>`;
    return;
  }
  if (kind === "playtester") {
    // Three protocol signals, three rows: the running session (an open feedback+draft issue),
    // the last finished session (newest non-draft `Playtest …`, usually closed — triage closes
    // them), and the untriaged queue (open non-draft feedback). Rows with more than one node
    // nest in a wrapper div, because `.row` is flex — same trap as the implementer lane's branch.
    const head = `<div class="state ${esc(lane.state)}">${esc(lane.state)}</div>`;
    const running = lane.running
      ? `<div class="row"><div>${issueLink(lane.running.number, `#${lane.running.number} ${lane.running.title}`)}` +
        `<div class="small muted">running — started ${esc(ago(lane.running.since))}</div></div></div>`
      : "";
    const last = lane.lastSession
      ? `<div class="row small"><div>last session: ${issueLink(lane.lastSession.number, `#${lane.lastSession.number} ${lane.lastSession.title}`)}` +
        ` <span class="muted">(${esc(lane.lastSession.state)})</span></div></div>`
      : "";
    const untriaged = lane.untriaged.length
      ? `<div class="small muted" style="margin-top:.5rem">Untriaged feedback:</div>` +
        lane.untriaged.map((i) =>
          `<div class="row">${issueLink(i.number, `#${i.number} ${i.title}`)}</div>`).join("")
      : "";
    body.innerHTML = `${head}${running}${last}${untriaged}<div class="small muted">${esc(lane.note)}</div>`;
    return;
  }
  if (kind === "reviewer") {
    body.innerHTML = `<div class="state ${lane.state}">${esc(lane.state)}</div>` + (lane.prs.length
      ? lane.prs.map((p) => `<div class="row">${prLink(p.number, `#${p.number} ${p.title}`)}</div>`).join("")
      : `<div class="small muted">${esc(lane.note)}</div>`);
    return;
  }
  const mergeable = lane.mergeable.length
    ? `<div class="small">Eligible now:</div>` + lane.mergeable.map((p) => `<div class="row">${prLink(p.number, `#${p.number} ${p.title}`)}</div>`).join("")
    : `<div class="small muted">${esc(lane.note)}</div>`;
  const blocked = lane.blocked.length
    ? `<div class="small muted" style="margin-top:.5rem">Blocked:</div>` + lane.blocked.map((p) =>
        `<div class="row"><div>${prLink(p.number, `#${p.number} ${p.title}`)}<div class="blockers">${p.blockers.map(esc).join(" · ")}</div></div></div>`).join("")
    : "";
  body.innerHTML = `<div class="state ${lane.state}">${esc(lane.state)}</div>${mergeable}${blocked}`;
}

function render(payload) {
  repo = payload.repo ?? repo;
  const s = payload.state;
  el("freshness").textContent = s
    ? `${payload.repo} · polled ${ago(payload.fetchedAt)} · every ${payload.pollSeconds}s`
    : "no data yet";

  const banner = el("stale-banner");
  if (payload.error) {
    banner.hidden = false;
    banner.innerHTML = s
      ? `GitHub poll failing — showing last good state from <strong>${esc(ago(payload.fetchedAt))}</strong>. ${esc(payload.error)}`
      : `GitHub poll failing and no state has been fetched yet. ${esc(payload.error)}`;
  } else {
    banner.hidden = true;
  }
  if (!s) return;

  renderLane(el("lane-human"), s.lanes.human, "human");
  renderLane(el("lane-implementer"), s.lanes.implementer, "implementer");
  renderLane(el("lane-reviewer"), s.lanes.reviewer, "reviewer");
  renderLane(el("lane-coordinator"), s.lanes.coordinator, "coordinator");
  renderLane(el("lane-playtester"), s.lanes.playtester, "playtester");

  const warn = el("warnings");
  warn.hidden = s.warnings.length === 0;
  el("warnings-body").innerHTML = s.warnings
    .map((w) => `<div class="row warn-${esc(w.severity)}">${esc(w.message)}</div>`).join("");

  el("pipeline-body").innerHTML = s.pipeline.map((g) => `
    <div class="milestone">
      <h3>${esc(g.milestone)}</h3>
      <div class="tasks">${g.tasks.map((t) => `
        <div class="task">
          <div class="stage stage-${esc(t.stage)}">${esc(t.stage)}</div>
          <div>${issueLink(t.number, `#${t.number} ${t.title}`)}</div>
          ${t.pr ? `<div class="small muted">${prLink(t.pr, `PR #${t.pr}`)}</div>` : ""}
        </div>`).join("")}</div>
    </div>`).join("");
}

async function tick() {
  try {
    render(await (await fetch("/api/state")).json());
  } catch (err) {
    el("freshness").textContent = `dashboard unreachable: ${err}`;
  }
}
tick();
setInterval(tick, REFRESH_MS);
