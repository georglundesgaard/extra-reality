/**
 * Browser push plumbing (round-6 Task 7): permission, PushManager subscription, and the
 * server-side registration, behind small functions the panel's toggle drives. Everything here
 * touches browser globals, so the jsdom tests mock navigator.serviceWorker / Notification.
 */
import { subscribePush, unsubscribePush } from "./net";

/** Whether this browser can do push at all (secure context, SW, Notification). */
export function pushSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator &&
    typeof Notification !== "undefined";
}

/** The current subscription, or null — drives the toggle's restored state on render. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/** VAPID keys travel base64url; PushManager wants raw bytes. */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * The toggle-ON flow: ask permission, subscribe the push manager with the server's VAPID key,
 * and register the subscription server-side. Throws "denied" when the player refuses — the
 * toggle reverts and shows the hint rather than pretending.
 */
export async function enablePush(vapidPublicKey: string): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("denied");
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
  const json = sub.toJSON();
  await subscribePush(sub.endpoint, json.keys?.p256dh ?? "", json.keys?.auth ?? "");
}

/** The toggle-OFF flow: unsubscribe the push manager and drop the server row. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (sub === null) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await unsubscribePush(endpoint);
}

/**
 * Maps a subscribe failure to the sentence the notify toggle shows (issue #333, from Georg's
 * first live use: with the server fully working, Chromium-family browsers can fail on THEIR OWN
 * push plumbing — Brave ships Google-services-for-push off, Chromium builds lack API keys, some
 * networks block GCM — and the raw message is honest but not actionable). Known shapes get a
 * hint that names the fix; anything unrecognized passes through verbatim, because swallowing an
 * unknown error into a generic sentence would hide exactly the diagnostic a bug report needs.
 */
export function pushErrorHint(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // The message as well as the name (issue #720): Chrome reports a denied push subscription as an
  // AbortError whose message is "Registration failed - permission denied", so the name check
  // alone let the PushManager's own noun reach the player — who has registered nothing. Playtest
  // #718 obs 2 read exactly that sentence in the Empire tab.
  if (
    msg === "denied" ||
    /permission denied/i.test(msg) ||
    (err instanceof Error && err.name === "NotAllowedError")
  ) {
    return "Notifications are blocked for this site — re-enable them in your browser's settings.";
  }
  if (/push daemon|push service error/i.test(msg)) {
    return (
      "Your browser can't reach its push service. Brave: enable 'Use Google services for push " +
      "messaging' in Settings → Privacy. Otherwise try Firefox or Chrome."
    );
  }
  return msg;
}
