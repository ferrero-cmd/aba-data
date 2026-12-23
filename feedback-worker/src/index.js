// Receives feedback from the app and files each note as an issue in a private GitHub repository.
// Nothing is stored or logged here. Setup: docs/FEEDBACK.md.
const MAX_BODY = 1100000; // characters: a note is tiny, a screenshot (base64 JPEG) up to a million
const KINDS = { bug: { title: "Bug", label: "bug" }, idea: { title: "Idea", label: "enhancement" } };

const JPEG = "data:image/jpeg;base64,";

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneLine = (s) => s.replace(/\s+/g, " ").trim();
// Notes are typed by strangers as far as GitHub is concerned: show them as plain text, with no formatting,
// images, @mentions or #links.
const plain = (s) => s.replace(/[\\`*_{}[\]()<>#+!|~&-]/g, "\\$&").replace(/@/g, "@\u200b").replace(/(https?):/gi, "$1\u200b:").replace(/www\./gi, "www\u200b.");

export function toIssue(data, imageUrl = "") {
  const note = text(data?.note, 4000);
  if (!note) return null;
  const kind = Object.hasOwn(KINDS, data.kind) ? KINDS[data.kind] : KINDS.bug;
  const first = oneLine(note);
  const at = new Date(data.at);
  const details = [
    ["From", oneLine(text(data.name, 60)) || "not given"],
    ["Written", Number.isNaN(at.getTime()) ? "" : at.toISOString()],
    ["App version", oneLine(text(data.version, 20))],
    ["Screen", oneLine(text(data.screen, 40))],
    ["Phone", oneLine(text(data.device, 300))],
    ["Note id", oneLine(text(data.id, 40))],
  ].filter(([, v]) => v);
  return {
    title: `${kind.title}: ${first.length > 70 ? `${first.slice(0, 70)}…` : first}`.replace(/@/g, "@\u200b"),
    body: `${plain(note).split(/\r?\n/).map((l) => `> ${l}`).join("\n")}\n\n${details.map(([k, v]) => `- **${k}:** ${plain(v)}`).join("\n")}${imageUrl ? `\n\n![Screenshot](${imageUrl}?raw=true)\n\n[Open the screenshot](${imageUrl})` : ""}`,
    labels: [kind.label],
  };
}

// Saves the screenshot in the private repository and returns its page address. The name comes from the
// note's id, so a note sent again after a failure finds the picture that's already there.
async function saveImage(github, data) {
  const id = /^[a-z0-9]{6,40}$/i.test(data.id) ? data.id : crypto.randomUUID();
  const path = `/contents/screenshots/${id}.jpg`;
  const res = await github("PUT", path, { message: "Add a feedback screenshot", content: data.image.slice(JPEG.length) });
  if (res.status === 201) return (await res.json()).content.html_url;
  if (res.status === 409 || res.status === 422) {
    const there = await github("GET", path);
    if (there.status === 200) return (await there.json()).html_url;
  }
  throw new Error(`GitHub answered ${res.status} for the screenshot`);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const cors = { "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN, Vary: "Origin" };
    const reply = (status, body) => Response.json(body, { status, headers: cors });
    if (origin !== env.ALLOWED_ORIGIN) return reply(403, { error: "Not allowed" });
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    }
    if (request.method !== "POST") return reply(405, { error: "POST only" });
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
      if (!success) return reply(429, { error: "Too many notes, try again in a minute" });
    }
    if (Number(request.headers.get("Content-Length")) > MAX_BODY) return reply(413, { error: "Too long" });
    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply(413, { error: "Too long" });
    let data = null;
    let ok = false;
    try { data = JSON.parse(raw); ok = !!toIssue(data); } catch { /* not JSON */ }
    // "/9j/" is how every JPEG file starts.
    if (ok && data.image != null) ok = typeof data.image === "string" && data.image.startsWith(`${JPEG}/9j/`);
    if (!ok) return reply(400, { error: "No note" });
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return reply(503, { error: "Not set up yet" });

    // Any failure is reported as one, so the app keeps the note and tries again later.
    try {
      const github = (method, path, body) => fetch(`https://api.github.com/repos/${env.GITHUB_REPO.trim()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN.trim()}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "aba-feedback" },
        body: body && JSON.stringify(body),
      });
      const imageUrl = data.image ? await saveImage(github, data) : "";
      const res = await github("POST", "/issues", toIssue(data, imageUrl));
      if (res.status === 201) return reply(201, { ok: true });
      console.error(`GitHub answered ${res.status}`);
    } catch (err) { console.error(`Not filed: ${err.message}`); }
    return reply(502, { error: "Couldn't file the note" });
  },
};
