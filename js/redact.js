// Pick a screenshot, cover anything private with black boxes, and get back a small JPEG.
// The boxes are painted into the pixels, and redrawing the picture drops its location and other hidden
// details, so what was covered never leaves the phone.
import { h, icon, toast } from "./ui.js";

const MAX_SIDE = 1600;
const MAX_CHARS = 1000000; // base64 length the feedback service accepts

export const pickImage = () => new Promise((resolve) => {
  const input = h("input", { type: "file", accept: "image/*", hidden: true });
  const done = (f) => { input.remove(); resolve(f); };
  input.addEventListener("change", () => done(input.files?.[0] || null));
  input.addEventListener("cancel", () => done(null));
  document.body.append(input);
  input.click();
});

// A shot is { base: canvas at its final size, boxes: [x, y, w, h][] in that canvas's pixels }.
export async function loadShot(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const base = h("canvas", { width: Math.max(1, Math.round(img.naturalWidth * scale)), height: Math.max(1, Math.round(img.naturalHeight * scale)) });
    const ctx = base.getContext("2d");
    ctx.fillStyle = "#fff"; // see-through parts of a PNG would turn black in a JPEG
    ctx.fillRect(0, 0, base.width, base.height);
    ctx.drawImage(img, 0, 0, base.width, base.height);
    return { base, boxes: [] };
  } finally { URL.revokeObjectURL(url); }
}

function paint(canvas, { base, boxes }) {
  const ctx = canvas.getContext("2d");
  ctx.drawImage(base, 0, 0);
  ctx.fillStyle = "#000";
  for (const b of boxes) ctx.fillRect(...b);
}

export function shotJpeg(shot) {
  const canvas = h("canvas", { width: shot.base.width, height: shot.base.height });
  paint(canvas, shot);
  for (const q of [0.85, 0.7, 0.5, 0.3]) {
    const url = canvas.toDataURL("image/jpeg", q);
    if (url.length <= MAX_CHARS) return url;
  }
  return null;
}

// Full-screen editor. Resolves to the shot with its boxes, or null if cancelled.
export function redact(shot) {
  return new Promise((resolve) => {
    const boxes = shot.boxes.map((b) => [...b]);
    const canvas = h("canvas", { class: "redact-canvas", width: shot.base.width, height: shot.base.height, role: "img", "aria-label": "Your screenshot. Drag to cover part of it." });
    const undo = h("button", { class: "btn", type: "button", onclick: () => { boxes.pop(); draw(); } }, icon.undo(), "Undo");
    let live = null;
    const draw = () => { paint(canvas, { base: shot.base, boxes: live ? [...boxes, live] : boxes }); undo.disabled = !boxes.length; };
    const done = (result) => { el.remove(); resolve(result); };

    const at = (ev) => {
      const r = canvas.getBoundingClientRect();
      const clamp = (v, max) => Math.max(0, Math.min(max, v));
      return [clamp((ev.clientX - r.left) * canvas.width / r.width, canvas.width), clamp((ev.clientY - r.top) * canvas.height / r.height, canvas.height)];
    };
    let from = null;
    let finger = null;
    canvas.addEventListener("pointerdown", (ev) => {
      if (finger != null) return;
      finger = ev.pointerId;
      from = at(ev);
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* the drag still works inside the picture */ }
    });
    canvas.addEventListener("pointermove", (ev) => {
      if (ev.pointerId !== finger) return;
      const [x, y] = at(ev);
      const [l, t] = [Math.floor(Math.min(x, from[0])), Math.floor(Math.min(y, from[1]))];
      live = [l, t, Math.ceil(Math.max(x, from[0])) - l, Math.ceil(Math.max(y, from[1])) - t];
      draw();
    });
    const end = (ev) => {
      if (ev.pointerId !== finger) return;
      finger = null;
      if (live && live[2] > 6 && live[3] > 6) boxes.push(live);
      else toast("Drag to draw a box");
      live = null;
      draw();
    };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);

    const el = h("div", { class: "redact", role: "dialog", "aria-modal": "true", "aria-label": "Cover private information" },
      h("div", { class: "redact-head" }, h("b", {}, "Drag a box over anything private"), h("span", {}, "Initials, names, notes. Never send photos of students.")),
      h("div", { class: "redact-stage" }, canvas),
      h("div", { class: "redact-foot" },
        h("button", { class: "btn", type: "button", onclick: () => done(null) }, "Cancel"),
        undo,
        h("button", { class: "btn primary", type: "button", onclick: () => done({ base: shot.base, boxes }) }, "Use it")));
    document.body.append(el);
    draw();
  });
}
