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
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); if (!status) throw new Error("down"); return new Response("{}", { status }); };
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
  assert.equal((await post({ note: "x".repeat(20000) })).status, 413);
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
