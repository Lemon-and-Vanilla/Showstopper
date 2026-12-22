/* Errors in this page go to Showstopper's activity log on the server (data/logs/), next to what was done just
   before, so a screen that broke can be looked into later. Loaded first. At most 20 a page load, each message once. */
const sent = new Set<string>();

function report(message: string, where: string, stack: string) {
  if (sent.size >= 20 || sent.has(message)) return;
  sent.add(message);
  const page = (location.hash || "#home").slice(0, 40);
  fetch("/api/client-log", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: message.slice(0, 300), where, stack: stack.slice(0, 1500), page }) }).catch(() => { /* the server is away */ });
}

window.addEventListener("error", e => {
  if (!e.message) return;     // (a picture or a script that didn't load: not an error in the page's code)
  report(e.message, e.filename ? `${e.filename.split("/").pop()}:${e.lineno}:${e.colno}` : "", e.error?.stack || "");
});
window.addEventListener("unhandledrejection", e => {
  const r = e.reason;
  report(r instanceof Error ? r.message : String(r), "a promise", r instanceof Error ? r.stack || "" : "");
});
