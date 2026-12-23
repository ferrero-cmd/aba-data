// Receives feedback from the app and files each note as an issue in a private GitHub repository.
// Nothing is stored or logged here. Setup: docs/FEEDBACK.md.
const MAX_BODY = 16000;
const KINDS = { bug: { title: "Bug", label: "bug" }, idea: { title: "Idea", label: "enhancement" } };

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneLine = (s) => s.replace(/\s+/g, " ").trim();
// Notes are typed by strangers as far as GitHub is concerned: show them as plain text, with no formatting,
// images, @mentions or #links.
const plain = (s) => s.replace(/[\\`*_{}[\]()<>#+!|~&-]/g, "\\$&").replace(/@/g, "@\u200b").replace(/(https?):/gi, "$1\u200b:").replace(/www\./gi, "www\u200b.");

export function toIssue(data) {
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
    body: `${plain(note).split(/\r?\n/).map((l) => `> ${l}`).join("\n")}\n\n${details.map(([k, v]) => `- **${k}:** ${plain(v)}`).join("\n")}`,
    labels: [kind.label],
  };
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
    let issue = null;
    try { issue = toIssue(JSON.parse(raw)); } catch { /* not JSON */ }
    if (!issue) return reply(400, { error: "No note" });
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return reply(503, { error: "Not set up yet" });

    // Any failure is reported as one, so the app keeps the note and tries again later.
    try {
      const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO.trim()}/issues`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN.trim()}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "aba-feedback" },
        body: JSON.stringify(issue),
      });
      if (res.status === 201) return reply(201, { ok: true });
      console.error(`GitHub answered ${res.status}`);
    } catch { console.error("GitHub couldn't be reached"); }
    return reply(502, { error: "Couldn't file the note" });
  },
};
