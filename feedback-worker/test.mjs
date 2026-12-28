// node test.mjs: the Worker with Discord and the Claude API played by a fake fetch

import assert from "node:assert/strict";
import worker from "./src/index.js";

const HOOK = "https://discord.com/api/webhooks/1/token";

const run = async ({ text, answer, status = 200, key = "test", discord = 200 }) => {
  const calls = { post: null, patch: null, claude: null };
  const waiting = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input.url ?? input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.startsWith("https://api.anthropic.com/")) {
      calls.claude = JSON.parse(init.body);
      const body = status === 200
        ? { type: "message", role: "assistant", content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn" }
        : { type: "error", error: { type: "invalid_request_error", message: "no" } };
      return Response.json(body, { status });
    }
    calls[method === "PATCH" ? "patch" : "post"] = { url, body: JSON.parse(init.body) };
    return Response.json({ id: "42" }, { status: discord });
  };
  const request = new Request("https://feedback.teamscanr.fr/", {
    method: "POST",
    headers: { Origin: "typer://app", "Content-Type": "application/json" },
    body: JSON.stringify({ rating: 4, text, app: "desktop", lang: "en" }),
  });
  const response = await worker.fetch(request, { DISCORD_WEBHOOK: HOOK, ANTHROPIC_API_KEY: key }, { waitUntil: (p) => waiting.push(p) });
  await Promise.all(waiting);
  return { ...calls, status: response.status };
};

const size = (embeds) => embeds.reduce((sum, embed) => sum + (embed.title?.length ?? 0) + (embed.description?.length ?? 0)
  + (embed.fields ?? []).reduce((all, field) => all + field.name.length + field.value.length, 0), 0);

// Another language: posted at once as it is, then edited with both texts
let out = await run({ text: "I love *this* app", answer: { source_language: "Anglais", is_french: false, translation: "J'adore *cette* app @everyone" } });
assert.equal(out.status, 204);
assert.equal(out.claude.model, "claude-sonnet-5-6");
assert.equal(out.post.url, `${HOOK}?wait=true`);
assert.equal(out.post.body.embeds[0].description, "I love \\*this\\* app");
assert.equal(out.patch.url, `${HOOK}/messages/42`);
assert.equal(
  out.patch.body.embeds[0].description,
  "**Original · Anglais**\nI love \\*this\\* app\n\n**Traduction en français**\nJ'adore \\*cette\\* app @​everyone",
);
assert.equal(out.patch.body.embeds[0].title, out.post.body.embeds[0].title);
assert.deepEqual(out.patch.body.allowed_mentions, { parse: [] });

// Already in French, no comment, no key: nothing to edit
out = await run({ text: "Super app", answer: { source_language: "Français", is_french: true, translation: "" } });
assert.equal(out.patch, null);
for (const options of [{ text: "" }, { text: "Hello", key: "" }]) {
  out = await run(options);
  assert.equal(out.status, 204);
  assert.equal(out.claude, null);
  assert.equal(out.patch, null);
}

// The translation fails: the feedback is still there, with a note
out = await run({ text: "Hello there", status: 400 });
assert.equal(out.status, 204);
assert.match(out.patch.body.embeds[0].description, /^Hello there\n\n\*Traduction automatique indisponible\.\*$/);

// Discord refuses: the app is told, and nothing is translated
out = await run({ text: "Hello there", discord: 500 });
assert.equal(out.status, 502);
assert.equal(out.claude, null);

// The longest texts stay under Discord's limits (4096 a description, 6000 in all)
for (const letter of ["a", "*"]) {
  out = await run({ text: letter.repeat(2000), answer: { source_language: "Anglais", is_french: false, translation: letter.repeat(5000) } });
  const { embeds } = out.patch.body;
  assert.equal(embeds.length, 2);
  assert.ok(embeds.every((embed) => embed.description.length <= 4096));
  assert.ok(size(embeds) <= 6000, `${size(embeds)}`);
  assert.ok(embeds[1].description.endsWith("…"));
}

console.log("ok");
