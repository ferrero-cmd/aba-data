import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Loaded as a data: URL because the Worker folder has no package.json to mark it as a module.
const { default: worker, toIssue } = await import(`data:text/javascript,${encodeURIComponent(readFileSync(new URL("../feedback-worker/src/index.js", import.meta.url), "utf8"))}`);

const O = "https://ferrero-cmd.github.io";
const env = { ALLOWED_ORIGIN: O, GITHUB_TOKEN: "secret-token", GITHUB_REPO: "me/notes" };
const post = (body, { origin = O, method = "POST", e = env } = {}) => worker.fetch(new Request("https://w.dev/", {
  method, headers: { Origin: origin }, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined }), e);
async function withGitHub(status, fn) {
  const calls = [], real = globalThis.fetch, err = console.error;
  console.error = () => {};
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); if (!status) throw new Error("down"); if (typeof status === "function") return status(url, init); return new Response("{}", { status }); };
  try { await fn(calls); } finally { globalThis.fetch = real; console.error = err; }
}

test("feedback: a note becomes an issue in the configured repository", () => withGitHub(201, async (calls) => {
  const res = await post({ kind: "idea", note: "Louder flash", name: "A", at: 0, version: "1.13", screen: "Live session" });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), O);
  assert.equal(calls[0].url, "https://api.github.com/repos/me/notes/issues");
  const issue = JSON.parse(calls[0].init.body);
  assert.deepEqual([issue.title, issue.labels], ["Idea: Louder flash", ["enhancement"]]);
  assert.match(issue.body, /Live session/);
}));

test("feedback: other sites, methods, junk and floods never reach GitHub", () => withGitHub(201, async (calls) => {
  assert.equal((await post({ note: "x" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(null, { method: "GET" })).status, 405);
  assert.equal((await post(null, { method: "OPTIONS" })).status, 204);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post("null")).status, 400);
  assert.equal((await post({ note: "  " })).status, 400);
  assert.equal((await post({ note: "x".repeat(1200000) })).status, 413);
  assert.equal((await post({ note: "x" }, { e: { ...env, LIMITER: { limit: async () => ({ success: false }) } } })).status, 429);
  assert.equal((await post({ note: "x" }, { e: { ALLOWED_ORIGIN: O } })).status, 503);
  assert.equal(calls.length, 0);
}));

test("feedback: a GitHub failure is reported (so the app keeps the note) without details", async () => {
  for (const status of [401, 500, 0]) await withGitHub(status, async () => {
    const res = await post({ note: "x" });
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes("secret"));
  });
});

test("feedback: notes show as plain text", () => {
  const { title, body } = toIssue({ kind: "constructor", note: "hi @someone\n![x](http://a.b/c) #1 <img>", name: "- x\n# y" });
  assert.ok(title.startsWith("Bug: ") && !title.includes("@someone"));
  assert.ok(!body.includes("@someone") && !body.includes("![x]") && !body.includes("http://") && !/[^\\]<img/.test(body));
  assert.equal(body.split("\n").filter((l) => l.startsWith("> ")).length, 2);
});

const IMG = "data:image/jpeg;base64,/9j/AAAA";
const page = "https://github.com/me/notes/blob/main/screenshots/abc123.jpg";
test("feedback: a screenshot is saved first, then linked from the issue", () => withGitHub(
  (url, { method }) => Response.json(method === "PUT" ? { content: { html_url: page } } : {}, { status: 201 }), async (calls) => {
    assert.equal((await post({ id: "abc123", note: "x", image: IMG })).status, 201);
    assert.deepEqual(calls.map((c) => [c.init.method, c.url.split("/notes")[1]]), [["PUT", "/contents/screenshots/abc123.jpg"], ["POST", "/issues"]]);
    assert.equal(JSON.parse(calls[0].init.body).content, "/9j/AAAA");
    assert.ok(JSON.parse(calls[1].init.body).body.includes(`![Screenshot](${page}?raw=true)`));
  }));

test("feedback: sending again after the picture was already saved still files the note", () => withGitHub(
  (url, { method }) => (method === "PUT" ? new Response("{}", { status: 422 }) : method === "GET" ? Response.json({ html_url: page }) : new Response("{}", { status: 201 })), async (calls) => {
    assert.equal((await post({ id: "abc123", note: "x", image: IMG })).status, 201);
    assert.ok(JSON.parse(calls.at(-1).init.body).body.includes(page));
  }));

test("feedback: no issue without its screenshot, only JPEGs, and ids can't choose the path", async () => {
  await withGitHub((url, { method }) => new Response("{}", { status: method === "PUT" ? 403 : 201 }), async (calls) => {
    assert.equal((await post({ id: "abc123", note: "x", image: IMG })).status, 502);
    assert.equal(calls.length, 1);
    assert.equal((await post({ note: "x", image: "data:text/html;base64,AAAA" })).status, 400);
    assert.equal((await post({ note: "x", image: 5 })).status, 400);
    await post({ id: "../../x", note: "x", image: IMG });
    assert.match(calls.at(-1).url, /\/contents\/screenshots\/[0-9a-f-]{36}\.jpg$/);
  });
});
