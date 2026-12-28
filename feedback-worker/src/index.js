// Takes the feedback sent from TypeR Studio (web/feedback.js) and passes it on to a Discord
// channel. The webhook's address stays here, as a secret (DISCORD_WEBHOOK): in the app's files,
// public, anyone could flood the channel with it or delete it.
//
// Once posted, a feedback in another language gets its French translation (translate.js), added
// to the same message: neither the person nor the channel waits for it.
//
// Test: npm test. Deploy: npm run deploy (in this folder). The secrets: npx wrangler secret put
// DISCORD_WEBHOOK, and ANTHROPIC_API_KEY for the translation (without it, there is none)

import { toFrench } from "./translate.js";

const ORIGINS = new Set(["https://typer.hayasaku.fr", "typer://app"]);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const MAX_TEXT = 2000;
const MAX_BODY = 8192;

const allowed = (origin) => ORIGINS.has(origin) || LOCAL.test(origin);

const cors = (origin) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
});

const reply = (status, origin, body) => new Response(body ? JSON.stringify(body) : null, {
  status,
  headers: { ...(origin ? cors(origin) : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
});

const clip = (value, length) => (typeof value === "string" ? value.trim().slice(0, length) : "");

// Shown as it was typed: no markdown, no link previews, no mentions
const plain = (text) => text.replace(/([\\`*_~|>#\[\]()-])/g, "\\$1").replace(/@/g, "@\u200b");

// Discord's limits: a description, and all the text of a message's embeds
const MAX_DESCRIPTION = 4096;
const MAX_EMBEDS = 6000;

// Cut before it is escaped, so that no escape is cut in half
const plainWithin = (text, length) => {
  if (plain(text).length <= length) return plain(text);
  let cut = text;
  while (cut && plain(cut).length >= length) cut = cut.slice(0, -Math.max(1, Math.ceil((plain(cut).length - length) / 2)));
  return `${plain(cut)}…`;
};

// The original and its translation in one embed, or in two when they are too long for one
const translated = (embed, text, { language, text: french }) => {
  const original = `**Original · ${plain(language)}**\n${plain(text)}`;
  const header = "**Traduction en français**\n";
  const both = `${original}\n\n${header}${plain(french)}`;
  if (both.length <= MAX_DESCRIPTION) return [{ ...embed, description: both }];
  const first = { ...embed, description: plain(text).length + 60 < MAX_DESCRIPTION ? original : plain(text) };
  const used = embed.title.length + first.description.length
    + embed.fields.reduce((sum, { name, value }) => sum + name.length + value.length, 0);
  const room = Math.min(MAX_DESCRIPTION, MAX_EMBEDS - used) - header.length;
  return [first, { description: header + plainWithin(french, room), color: embed.color }];
};

const post = (url, method, embeds) => fetch(url, {
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ...(method === "POST" ? { username: "TypeR Studio feedback" } : {}), embeds, allowed_mentions: { parse: [] } }),
});

const addTranslation = async (env, sent, embed, text) => {
  try {
    const { id } = await sent.json();
    let embeds;
    try {
      const translation = await toFrench(env, text);
      if (!translation) return;
      embeds = translated(embed, text, translation);
    } catch (error) {
      console.warn("No translation", error);
      embeds = [{ ...embed, description: `${embed.description}\n\n*Traduction automatique indisponible.*`.slice(0, MAX_DESCRIPTION) }];
    }
    const url = new URL(env.DISCORD_WEBHOOK);
    url.pathname += `/messages/${id}`;
    const edited = await post(url, "PATCH", embeds);
    if (!edited.ok) console.warn("Discord refused the translation", edited.status, await edited.text());
  } catch (error) {
    console.warn("The translation was not added", error);
  }
};

const REPO = "https://github.com/ScanR/TypeR-Studio";
const FROM = { first: "Asked after the first session", asked: "Asked by itself", menu: "Help → Send Feedback…" };

const COLORS = [0xe5534b, 0xe5534b, 0xf2a33a, 0xf2d03a, 0x6cc644, 0x288edf];

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    if (!allowed(origin)) return reply(403);
    if (request.method === "OPTIONS") return reply(204, origin);
    if (request.method !== "POST") return reply(405, origin);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: ip });
      if (!success) return reply(429, origin, { error: "too many" });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply(413, origin);
    let data;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      return reply(400, origin);
    }
    const rating = Number(data.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return reply(400, origin);
    const text = clip(data.text, MAX_TEXT);
    const app = clip(data.app, 20) || "?";
    const lang = clip(data.lang, 10) || "?";
    const days = Number.isFinite(Number(data.days)) ? Math.max(0, Math.min(9999, Math.round(Number(data.days)))) : null;
    // Sent by the app since it says which one it is: older ones send none of these
    const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(data.version) ? data.version : "";
    const commit = /^[0-9a-f]{7,40}$/.test(data.commit) ? data.commit.slice(0, 12) : "";
    const committed = Date.parse(data.committed);
    const system = clip(data.system, 40);
    const browser = clip(data.browser, 40);
    const from = FROM[data.from] || (data.kind === "first" ? FROM.first : "");
    const contact = clip(data.contact, 40);

    const files = commit
      ? `[\`${commit}\`](${REPO}/commit/${commit})${Number.isFinite(committed) ? ` · <t:${Math.floor(committed / 1000)}:f>` : ""}${data.update === true ? "\nupdate waiting for the next start" : ""}`
      : "";
    const fields = [
      { name: "App", value: plain(version ? `${app} ${version}` : app), inline: true },
      files ? { name: "Files", value: files, inline: true } : null,
      system || browser ? { name: "System", value: plain([system, browser].filter(Boolean).join(" · ")), inline: true } : null,
      { name: "Language", value: plain(lang), inline: true },
      days !== null ? { name: "Use", value: `${days} day${days === 1 ? "" : "s"}`, inline: true } : null,
      from ? { name: "From", value: plain(from), inline: true } : null,
      contact ? { name: "Discord", value: plain(contact), inline: true } : null,
    ].filter(Boolean);

    const stars = "★".repeat(rating) + "☆".repeat(5 - rating);
    const embed = {
      title: `${data.kind === "first" ? "First experience · " : ""}${stars}  ${rating}/5`,
      description: text ? plain(text) : "*No comment*",
      color: COLORS[rating],
      fields,
      timestamp: new Date().toISOString(),
    };

    if (!env.DISCORD_WEBHOOK) return reply(500, origin, { error: "not set up" });
    const url = new URL(env.DISCORD_WEBHOOK);
    url.searchParams.set("wait", "true"); // Discord then answers with the message, to edit it
    const sent = await post(url, "POST", [embed]);
    if (!sent.ok) {
      console.warn("Discord refused the feedback", sent.status, await sent.text());
      return reply(502, origin, { error: "not delivered" });
    }
    if (text && env.ANTHROPIC_API_KEY) ctx.waitUntil(addTranslation(env, sent, embed, text));
    return reply(204, origin);
  },
};
