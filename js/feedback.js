// "Send feedback": a note is saved on the phone first, then sent to the feedback service (feedback-worker/).
// With no signal it waits here and goes out later. Only what's in sendable() leaves the phone.
import * as db from "./db.js";
import { APP_VERSION, uid } from "./model.js";
import { loadShot, pickImage, redact, shotJpeg } from "./redact.js";
import { field, h, icon, segmented, sheet, toast } from "./ui.js";

// The service's address, from docs/FEEDBACK.md. While it's empty the feedback buttons are hidden.
export const FEEDBACK_URL = "https://aba-feedback.aba-data-app.workers.dev/";
export const feedbackOn = () => !!FEEDBACK_URL;

// Each waiting note is its own record in the settings store, so it's never part of a backup.
const PREFIX = "feedback:";
const waiting = async () => (await db.getAll("settings")).filter((r) => String(r.id).startsWith(PREFIX))
  .sort((a, b) => !!a.image - !!b.image || a.at - b.at); // plain notes first: they get through on a weak signal
const sendable = ({ id, kind, note, name, at, screen, version, device, image }) =>
  ({ id: id.slice(PREFIX.length), kind, note, name, at, screen, version, device, image });

// Sends everything that's waiting. A note is only removed once the service confirms it. Calls while one is under way share it, then check for newer notes.
let sending = null;
export async function flushFeedback() {
  if (!feedbackOn()) return;
  while (sending) await sending;
  sending = (async () => {
    for (const item of await waiting()) {
      try {
        const res = await fetch(FEEDBACK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sendable(item)), signal: AbortSignal.timeout?.(item.image ? 60000 : 15000) });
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
let draft = { kind: "bug", note: "", shot: null }; // kept if the sheet is closed by accident
export async function feedbackSheet(screen, observer = "") {
  const at = Date.now();
  const queued = (await waiting()).length;
  const note = h("textarea", { class: "input", rows: 4, maxlength: 4000, value: draft.note, placeholder: HINTS[draft.kind],
    oninput: () => { draft.note = note.value; } });
  const name = h("input", { class: "input", maxlength: 60, value: observer, autocomplete: "off" });
  // One optional screenshot, always shown in the cover-up editor before it's attached.
  const shotBox = h("div", { class: "shot-box" });
  const drawShot = () => {
    const jpeg = draft.shot && shotJpeg(draft.shot);
    shotBox.replaceChildren(...(jpeg ? [
      h("button", { class: "shot-thumb", type: "button", onclick: () => edit(draft.shot), "aria-label": "Edit screenshot" }, h("img", { src: jpeg, alt: "Your screenshot" })),
      h("div", { class: "shot-btns" },
        h("button", { class: "btn small", type: "button", onclick: () => edit(draft.shot) }, "Cover more"),
        h("button", { class: "btn small ghost", type: "button", onclick: () => { draft.shot = null; drawShot(); } }, "Remove"))]
      : [h("button", { class: "btn dashed", type: "button", onclick: add }, icon.plus(), "Add a screenshot")]));
  };
  const edit = async (shot) => {
    const edited = await redact(shot);
    if (!edited) return;
    if (!shotJpeg(edited)) { toast("That picture is too big to send"); return; }
    draft.shot = edited;
    drawShot();
  };
  const add = async () => {
    const file = await pickImage();
    if (!file) return;
    let shot;
    try { shot = await loadShot(file); } catch { toast("Couldn't open that picture"); return; }
    await edit(shot);
  };
  drawShot();
  sheet("Send feedback", (close) => h("div", { class: "stack" },
    segmented([["bug", "Something's wrong"], ["idea", "Idea"]], draft.kind, (v) => { draft.kind = v; note.placeholder = HINTS[v]; }),
    note,
    shotBox,
    h("p", { class: "feedback-warn" }, "Please don't include student names or initials."),
    field("Your name (optional)", name),
    h("p", { class: "muted small" }, "Sends your note, name, the time, this screen's name, the app version and your phone type, plus the screenshot if you add one. The app never adds client or session data."),
    queued ? h("p", { class: "muted small" }, `${queued} earlier note${queued === 1 ? "" : "s"} still waiting to send.`) : null,
    h("button", { class: "btn big primary", type: "button", onclick: async () => {
      if (!note.value.trim()) { toast("Type a note first"); note.focus(); return; }
      const item = { id: PREFIX + uid(), kind: draft.kind, note: note.value.trim(), name: name.value.trim(), at, screen, version: APP_VERSION, device: navigator.userAgent.slice(0, 300), ...(draft.shot ? { image: shotJpeg(draft.shot) } : {}) };
      try { await db.put("settings", item); } catch { toast("Couldn't save — storage full?"); return; }
      draft = { kind: "bug", note: "", shot: null };
      close();
      await flushFeedback();
      const unsent = await db.get("settings", item.id);
      toast(unsent ? "Saved. It will send by itself later" : "Thanks! Feedback sent");
    } }, "Send")));
}
