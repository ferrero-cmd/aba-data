// "Send feedback": a note is saved on the phone first, then sent to the feedback service (feedback-worker/).
// With no signal it waits here and goes out later. Only what's in sendable() leaves the phone.
import * as db from "./db.js";
import { APP_VERSION, uid } from "./model.js";
import { field, h, segmented, sheet, toast } from "./ui.js";

// The service's address, from docs/FEEDBACK.md. While it's empty the feedback buttons are hidden.
export const FEEDBACK_URL = "https://aba-feedback.aba-data-app.workers.dev/";
export const feedbackOn = () => !!FEEDBACK_URL;

// Each waiting note is its own record in the settings store, so it's never part of a backup.
const PREFIX = "feedback:";
const waiting = async () => (await db.getAll("settings")).filter((r) => String(r.id).startsWith(PREFIX)).sort((a, b) => a.at - b.at);
const sendable = ({ id, kind, note, name, at, screen, version, device }) =>
  ({ id: id.slice(PREFIX.length), kind, note, name, at, screen, version, device });

// Sends everything that's waiting. A note is only removed once the service confirms it. Calls while one is under way share it, then check for newer notes.
let sending = null;
export async function flushFeedback() {
  if (!feedbackOn()) return;
  while (sending) await sending;
  sending = (async () => {
    for (const item of await waiting()) {
      try {
        const res = await fetch(FEEDBACK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sendable(item)), signal: AbortSignal.timeout?.(15000) });
        if (!res.ok) continue;
      } catch { break; } // no signal: the rest wouldn't get through either
      await db.del("settings", item.id);
    }
  })().catch((err) => console.error(err));
  try { await sending; } finally { sending = null; }
}

// Retries when the app opens, the signal comes back, or the app comes back on screen.
export function watchFeedback() {
  if (!feedbackOn()) return;
  flushFeedback();
  window.addEventListener("online", () => flushFeedback());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flushFeedback(); });
}

const HINTS = {
  bug: "What were you doing, what happened, and what did you expect to happen?",
  idea: "What would you like to do, and when would it help?",
};
let draft = { kind: "bug", note: "" }; // kept if the sheet is closed by accident
export async function feedbackSheet(screen, observer = "") {
  const at = Date.now();
  const queued = (await waiting()).length;
  const note = h("textarea", { class: "input", rows: 4, maxlength: 4000, value: draft.note, placeholder: HINTS[draft.kind],
    oninput: () => { draft.note = note.value; } });
  const name = h("input", { class: "input", maxlength: 60, value: observer, autocomplete: "off" });
  sheet("Send feedback", (close) => h("div", { class: "stack" },
    segmented([["bug", "Something's wrong"], ["idea", "Idea"]], draft.kind, (v) => { draft.kind = v; note.placeholder = HINTS[v]; }),
    note,
    h("p", { class: "feedback-warn" }, "Please don't include student names or initials."),
    field("Your name (optional)", name),
    h("p", { class: "muted small" }, "Sends your note, name, the time, this screen's name, the app version and your phone type. No client or session data."),
    queued ? h("p", { class: "muted small" }, `${queued} earlier note${queued === 1 ? "" : "s"} still waiting to send.`) : null,
    h("button", { class: "btn big primary", type: "button", onclick: async () => {
      if (!note.value.trim()) { toast("Type a note first"); note.focus(); return; }
      const item = { id: PREFIX + uid(), kind: draft.kind, note: note.value.trim(), name: name.value.trim(), at, screen, version: APP_VERSION, device: navigator.userAgent.slice(0, 300) };
      try { await db.put("settings", item); } catch { toast("Couldn't save — storage full?"); return; }
      draft = { kind: "bug", note: "" };
      close();
      await flushFeedback();
      const unsent = await db.get("settings", item.id);
      toast(unsent ? "Saved. It will send by itself later" : "Thanks! Feedback sent");
    } }, "Send")));
}
