import type { ReleaseNote } from "../releaseNotes";

/**
 * The News tab: what changed in the game, newest release first (issue #627).
 *
 * Deploys used to land silently — a renamed button or a changed rule with nothing saying what
 * changed or when. This is the standing surface for that, which is why it is a drawer tab rather
 * than a modal or a first-login card: the tutorial card is for first steps, news is a state, and
 * the ☰ badge already knows how to signal a state.
 *
 * `seenId` is the newest note the player has already opened this tab on — null on a first visit,
 * which marks nothing: a new player should not arrive to a backlog they never missed.
 */
export function renderNews(container: HTMLElement, notes: ReleaseNote[], seenId: string | null): void {
  container.innerHTML = "";

  if (notes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "news-empty";
    empty.textContent = "No release notes yet.";
    container.appendChild(empty);
    return;
  }

  for (const note of notes) {
    const section = document.createElement("section");
    section.className = "news-note";

    const title = document.createElement("h3");
    title.className = "news-title";
    title.textContent = `${note.id} — ${note.title}`;
    // String comparison is date comparison for ISO dates, and the ids are exactly that.
    if (seenId !== null && note.id > seenId) {
      const mark = document.createElement("span");
      mark.className = "news-new";
      mark.textContent = "New";
      title.appendChild(mark);
    }
    section.appendChild(title);

    const list = document.createElement("ul");
    list.className = "news-bullets";
    for (const bullet of note.bullets) {
      const item = document.createElement("li");
      // textContent, not innerHTML: a note is copy from a repo file, and copy renders as copy.
      item.textContent = bullet;
      list.appendChild(item);
    }
    section.appendChild(list);
    container.appendChild(section);
  }
}
