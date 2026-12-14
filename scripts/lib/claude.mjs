// The Claude calls: pick the issue's stories, rewrite their headlines, then fact-check the rewrites.
import Anthropic from "@anthropic-ai/sdk";

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

async function askJson(client, { model, effort, system, user, schema }) {
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 32000,
    betas: [FALLBACK_BETA],
    // If a safety classifier declines the request, the API re-runs it on Anthropic's recommended fallback model.
    fallbacks: "default",
    output_config: { effort, format: { type: "json_schema", schema } },
    // toWellFormed: a lone emoji half anywhere (feeds, Sheet notes) makes the request body invalid JSON (400).
    system: system.toWellFormed(),
    messages: [{ role: "user", content: user.toWellFormed() }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error(`Claude declined: ${JSON.stringify(msg.stop_details)}`);
  if (msg.stop_reason === "max_tokens") throw new Error("Claude ran out of output tokens");
  const textOut = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { data: JSON.parse(textOut), usage: msg.usage, model: msg.model };
}

// arcNames: the active story arcs; when given, every pick also names its arc ("none", "new" or an arc name).
// extra: when true, the pick may also carry `extra` (a must-not-miss story beyond the issue's room).
const pickShape = (sectionKeys, arcNames, extra = false) => ({
  type: "object",
  additionalProperties: false,
  required: ["item_id", "section", "story", "path", "helpline", ...(arcNames ? ["arc"] : [])],
  properties: {
    item_id: { type: "string", description: "id of the single candidate item to link to" },
    section: { type: "string", enum: sectionKeys },
    story: { type: "string", description: "five to ten words naming the story" },
    path: { type: "string", enum: ["consensus", "independent", "neutral"] },
    helpline: { type: "boolean", description: "true only for kept suicide-related items" },
    ...(arcNames ? { arc: { type: "string", enum: [...arcNames, "new", "none"], description: "the story arc this item moves forward" } } : {}),
    ...(extra ? { extra: { type: "boolean", description: "true only for a must-not-miss story picked beyond the issue's room" } } : {}),
  },
});

// sections: [{key, title, max, covers}] with max already reduced by the editor's own links in that section.
// budget: total links Claude may pick across all sections (the lead not included). needLead: false when the editor set the lead.
// arcs: the active story arcs [{name}] (empty: no arc tagging). Then editor_arcs tags the editor's own links too.
// extraMax: how many must-not-miss picks may run beyond the room (0: none). feedback: the editor's recent edits.
// firstPlaces: sections that take their first place before any section takes a second (see scripts/lib/picks.mjs).
export async function selectStories({ client, settings, editorial, candidates, sections, budget, needLead, manual, windowText, arcs = [], extraMax = 0, feedback = "", firstPlaces = [] }) {
  const keys = sections.map((s) => s.key);
  const arcNames = arcs.length ? arcs.map((a) => a.name) : null;
  const picksSchema = { type: "array", items: pickShape(keys, arcNames, extraMax > 0), description: "section picks in rank order within each section; never repeats the lead story" };
  const properties = { ...(needLead ? { lead: pickShape(keys, arcNames) } : {}), picks: picksSchema };
  const required = [...(needLead ? ["lead"] : []), "picks"];
  if (arcNames && manual.length) {
    properties.editor_arcs = {
      type: "array",
      description: "the arc of each of the editor's own links, by its number in the list",
      items: { type: "object", additionalProperties: false, required: ["link", "arc"], properties: { link: { type: "integer" }, arc: { type: "string", enum: [...arcNames, "none"] } } },
    };
    required.push("editor_arcs");
  }
  const schema = { type: "object", additionalProperties: false, required, properties };
  const sectionList = [
    `This issue has room for ${budget} section links in total${needLead ? ", plus the lead" : " (the editor has chosen the lead himself, so do not pick one)"}. Spread them across the sections below in the order listed, each up to its maximum.${firstPlaces.length ? ` First give ${firstPlaces.join(", ")} one link each, in that order, then the second links in the order listed: when room is short, a section loses its second link before another section goes empty.` : ""} Fewer strong links beat a full page of weak ones.`,
    ...sections.map((s) => `- ${s.key} (${s.title}): up to ${s.max}. Covers ${s.covers}.`),
    ...(extraMax > 0
      ? [`\nBeyond that room you may add up to ${extraMax} extra picks, marked extra: true, in any section above, only for a story the readers must not miss this period (one they would be embarrassed not to know at dinner). Most issues need none. The editor reviews every extra pick.`]
      : []),
  ].join("\n");
  const system = editorial.replaceAll("{{independentPathMax}}", String(settings.independentPathMax)).replaceAll("{{sectionList}}", sectionList) + feedback;
  const flags = (c) =>
    [c.paywalled && "PAYWALLED", c.focusOnly && "FOCUS-ONLY", c.hindi && "HINDI", c.kind === "video" && `VIDEO ${c.seconds ? Math.round(c.seconds / 60) + "m" : "?m"}`].filter(Boolean).join(" ");
  const lines = candidates.map((c) => [c.cid, c.role, c.source + (c.tag ? ` [${c.tag}]` : ""), c.published.slice(0, 16), flags(c), c.title, c.summary].join(" | "));
  const manualNote = manual.length
    ? `\n\nThe editor has already placed these links in this issue. Do not pick the same stories again:\n${manual.map((m, n) => `${n + 1}. ${m.headline || m.title || m.url}`).join("\n")}`
    : "";
  const user =
    `This issue is dated ${settings.today} (Dubai time) and covers ${windowText}. Here are ${candidates.length} candidate items, one per line:\n` +
    `id | role | source | published (UTC) | flags | title | summary\n\n${lines.join("\n")}${manualNote}\n\n` +
    `At most ${settings.hindiMax} picks in total may be flagged HINDI. Prefer videos of ${settings.preferVideoMinutes} minutes or less.\n\n` +
    `Apply the editorial rules and return ${needLead ? "the lead and " : ""}the section picks.`;
  return askJson(client, { model: settings.model, effort: settings.effort, system, user, schema });
}

export async function rewriteHeadlines({ client, settings, voice, styleExamples, picks }) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["headlines"],
    properties: {
      headlines: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["item_id", "headline"],
          properties: { item_id: { type: "string" }, headline: { type: "string" } },
        },
      },
    },
  };
  let system = voice;
  if (styleExamples.length) {
    system +=
      "\n\n## Corrections from the editor (most recent first, these override the starter examples)\n\n| Original | Claude wrote | Editor rewrote it as |\n| --- | --- | --- |\n" +
      styleExamples.map((e) => `| ${e.original_headline} | ${e.ai_headline} | ${e.my_headline} |`).join("\n");
  }
  const lines = picks.map((p) => `${p.cid} | ${p.isLead ? "LEAD" : p.section} | ${p.source}${p.kind === "video" ? " (video)" : ""} | ${p.title} | ${p.summary || ""}`);
  const user = `Rewrite these ${picks.length} headlines. One line per item:\nid | section | source | original headline | summary\n\n${lines.join("\n")}`;
  return askJson(client, { model: settings.model, effort: settings.effort, system, user, schema });
}

// Checks each rewrite against its source text; anything unsupported falls back to the original headline.
export async function verifyHeadlines({ client, settings, pairs }) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["results"],
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["item_id", "supported", "problem"],
          properties: { item_id: { type: "string" }, supported: { type: "boolean" }, problem: { type: "string" } },
        },
      },
    },
  };
  const system =
    "You are a fact-checker for a news headline board. For each item, decide whether every factual claim in the REWRITE is supported by the ORIGINAL headline or the SUMMARY. " +
    "Jokes, tone, slang and rhetorical questions are fine. Unsupported: added numbers, names, places, dates, causes, motives or events; a changed meaning; a claim stated as fact that the source only reports as an allegation. " +
    "A person's name is supported only if that same name appears in the ORIGINAL or the SUMMARY: naming someone the source describes only by role or title (for example 'senior AISA leaders' or 'the AISA president') is an added name, even if you know who holds the role. " +
    "Set supported=false and name the problem in a few words when anything is unsupported; otherwise supported=true and problem empty.";
  const user = pairs
    .map((p) => `ID: ${p.cid}\nORIGINAL: ${p.title}\nSUMMARY: ${p.summary || "(none)"}\nREWRITE: ${p.headline}`)
    .join("\n\n");
  return askJson(client, { model: settings.model, effort: "low", system, user, schema });
}

// The fortnightly recap: for each arc, what changed over the last issues (from their headlines only), and one recall
// question with its answer.
export async function writeRecap({ client, settings, arcs, links }) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["arcs"],
    properties: {
      arcs: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["arc", "changed", "question", "answer", "so_far_draft"],
          properties: {
            arc: { type: "string", enum: arcs.map((a) => a.name) },
            changed: { type: "string", description: "two or three short sentences: what moved on this storyline in these issues" },
            question: { type: "string", description: "one recall question a reader who followed the links can answer" },
            answer: { type: "string", description: "the answer, a few words" },
            so_far_draft: { type: "string", description: "the editor's SO FAR rewritten to take in what these links add; for the editor to approve" },
          },
        },
      },
    },
  };
  const system =
    "You write the fortnightly recap of The Daily TL;DR, a news link board for five readers aged 19 to 25 in India. The aim is that they remember a handful of big running stories. " +
    "For each story arc that has links below, write what changed in two or three short, plain sentences, then one recall question with a short answer. " +
    "Use only facts stated in the headlines and original headlines given. Add no names, numbers, dates, causes or events they do not contain; report allegations as allegations. " +
    "The question tests the most important development, not trivia, and its answer is in the headlines. No em dashes. Skip arcs with no links. " +
    "Then draft so_far_draft, an update of the editor's SO FAR for him to approve: keep his wording, framing and angle wherever the new links do not change them; " +
    "add only what the links establish (a new development, decision, number or turn), replace any line they show is out of date, and drop nothing else. " +
    "Weigh the period as a whole: one dramatic link does not redefine the storyline. Same facts rule as above. Keep it about as long as his SO FAR, at most 700 characters. " +
    "If the links add nothing that belongs in a running summary, return his SO FAR unchanged.";
  const user = arcs
    .map((a) => {
      const mine = links.filter((l) => l.arc === a.name);
      if (!mine.length) return "";
      return `ARC: ${a.name}\nSO FAR (the editor's summary, background only): ${a.so_far || "(none)"}\n${mine.map((l) => `- ${l.date} | ${l.source} | ${l.headline} | original: ${l.original}`).join("\n")}`;
    })
    .filter(Boolean)
    .join("\n\n");
  return askJson(client, { model: settings.model, effort: "low", system, user, schema });
}

export function makeClient() {
  return new Anthropic();
}
