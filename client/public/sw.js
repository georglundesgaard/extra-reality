/**
 * Extra Reality's service worker (round-6 Task 7): web-push delivery and the PWA shell's entry.
 * Dependency-free and tiny on purpose — it re-runs on every push while the site is closed.
 *
 * Registered as a module (main.ts passes {type: "module"}), which is also what lets the pure
 * payload parser below be imported by a vitest node test without faking a worker global.
 */

/**
 * Push payloads are the one-line strings Push.kt composes ("Tick 2401: a force in battle (−12)").
 * Pure: string in, {title, body} out. The tick prefix becomes the title so the notification
 * center groups by moment; anything unparseable falls back to a generic title with the raw text
 * as body — a malformed payload must still buzz, not vanish.
 */
export function parsePushPayload(text) {
  const match = /^(Tick \d+):\s*(.*)$/.exec(text ?? "");
  if (match) return { title: `Extra Reality — ${match[1]}`, body: match[2] };
  return { title: "Extra Reality", body: text || "Something happened — come look." };
}

// Worker-only wiring, guarded so a vitest node import of the parser does not explode.
if (typeof self !== "undefined" && typeof self.addEventListener === "function" && "registration" in self) {
  self.addEventListener("push", (event) => {
    const { title, body } = parsePushPayload(event.data ? event.data.text() : "");
    // tag collapses repeats: a phone left alone for three ticks shows ONE notification, the
    // latest — not a pile of stale ones all saying "come look".
    event.waitUntil(self.registration.showNotification(title, { body, tag: "xr-tick", icon: "/icon-512.png" }));
  });

  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
        const existing = clients.find((c) => "focus" in c);
        return existing ? existing.focus() : self.clients.openWindow("/");
      })
    );
  });
}
