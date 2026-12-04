// Writer prompt assembly + output parsing (Phase 4).
//
// The prompt is assembled from the editorial brief, the fact licenses and
// the structure template. Originality is enforced in the system prompt:
// the writer must synthesize — it must not preserve source sentence
// structures, paragraph order, distinctive phrasing or the source outline.

import type { FactLicense } from "./types";
import { renderBriefForWriter } from "./brief-builder";
import { renderStructureSpec, getStructureSpec } from "./structure";
import { NEWS_TYPES } from "./editorial-qa";
import { clampUntrustedContent, SOURCE_DATA_RULES, wrapUntrustedContent } from "../prompt-injection";
import type { EditorialBrief, ParsedArticle, SiteValueBlock } from "./types";

export type WriterPromptInput = {
  brief: EditorialBrief;
  licenses: FactLicense[];
  siteValueBlocks: SiteValueBlock[];
  /** Previous article body for update runs. */
  previousArticle?: { title: string; bodyHtml: string } | null;
  updateDelta?: { newFacts: string[]; changedFacts: Array<{ factKey: string; before: string; after: string }> } | null;
  language: "es" | "en";
  /** Editorial plan guidance (outline, questions, CTA…) — planning data, treated as untrusted. */
  editorialGuidance?: string[];
  /** Approved plan outline: rendered as the required H2 sections (structure template). */
  plannedOutline?: string[];
};

export type WriterPrompt = {
  systemPrompt: string;
  userPrompt: string;
};

const ORIGINALITY_RULES_EN = [
  "You are an original editorial writer. You SYNTHESIZE evidence — you never translate, paraphrase or lightly rewrite a source article.",
  "Never preserve from any source: sentence structures, paragraph order, distinctive phrasing, or the article outline.",
  "Write every sentence in your own words. Two independent sentences may not match any source sentence word-for-word.",
  "Do not quote sources unless the editorial brief explicitly requires attribution.",
  "When attribution is required, attribute clearly («according to Variety», with the source name) instead of quoting.",
  "Never copy promotional copy, plot summaries, or critic text verbatim. Summaries must be your own synthesis.",
  "Never add facts that are not in the fact ledger. If the ledger does not say it, do not write it.",
  "Write in the target language of the site. Match the brand voice implied by the brief.",
].join("\n");

const ORIGINALITY_RULES_ES = [
  "Eres un redactor editorial original. SINTETIZAS la evidencia — nunca traduces, parafraseas ni reescribes ligeramente un artículo fuente.",
  "No conserves de ninguna fuente: estructuras de frases, orden de párrafos, frases distintivas ni el esquema del artículo.",
  "Escribe cada frase con tus propias palabras. Ninguna frase debe coincidir palabra por palabra con una frase fuente.",
  "No cites fuentes salvo que el brief editorial lo exija explícitamente.",
  "Cuando se requiera atribución, atribuye con claridad («según Variety», con el nombre de la fuente) en lugar de citar.",
  "Nunca copies texto promocional, sinopsis o críticas literalmente. Las sinopsis deben ser tu propia síntesis.",
  "No añadas hechos que no estén en el libro mayor de hechos (fact ledger). Si el ledger no lo dice, no lo escribas.",
  "Escribe en el idioma objetivo del sitio y respeta la voz de marca.",
].join("\n");

function renderFactLedgerBlock(licenses: FactLicense[]): string[] {
  const lines = ["FACT LEDGER (the only facts you may use):"];
  if (licenses.length === 0) {
    lines.push("- (empty ledger — you must not state any specific facts)");
    return lines;
  }
  for (const license of licenses) {
    const sources = license.sources.map((source) => `${source.publisher ?? "unknown"}${source.url ? ` <${source.url}>` : ""}`).join(", ");
    lines.push(
      `- [${license.factKey}] "${license.statement}" — usage: ${license.usage} — ${license.phrasingHint} — sources: ${sources} — alternatives: ${license.alternatives.join(" | ") || "(none)"}`,
    );
  }
  return lines;
}

function renderSiteValueBlock(siteValueBlocks: SiteValueBlock[]): string[] {
  if (siteValueBlocks.length === 0) {
    return ["SITE VALUE (none available for this story)"];
  }
  const lines = ["SITE VALUE (validated data only — include where editorially useful):"];
  for (const block of siteValueBlocks) {
    lines.push(`- ${block.title}: ${block.lines.join("; ")}`);
  }
  return lines;
}

export const WRITER_OUTPUT_FORMAT = [
  "Respond with STRICT JSON only — no markdown fences, no commentary:",
  `{
  "title": "article title",
  "h1": "H1 heading (may equal the title)",
  "excerpt": "short excerpt, 20-40 words",
  "bodyHtml": "<h2>…</h2><p>…</p> (clean HTML: h2/h3/p/ul/ol/li/strong/a, plus aside/table/thead/tbody/tr/th/td only for blocks the structure asks for)",
  "seoTitle": "SEO title, 35-70 characters",
  "seoDescription": "meta description, 110-165 characters",
  "semanticKeywords": ["5-8 short related search terms (≤4 words) the article covers"],
  "claims": [
    { "text": "sentence that states the fact", "factKey": "matching ledger key or null", "attributionRequired": false }
  ]
}`,
  "claims: only the 15 most important factual claims, each one short sentence.",
].join("\n");

/** QA counts a related term as covered only when its exact words appear, so the writer gets them verbatim. */
function relatedTermsLine(terms: string[] | undefined): string[] {
  const list = [...new Set((terms ?? []).map((term) => term.trim()).filter(Boolean))];
  if (!list.length) return [];
  return [`Related search terms: work each of these into a heading or a natural sentence with these exact words (inflect nothing), at least ${Math.ceil(list.length * 0.7)} of the ${list.length}: ${list.map((term) => `«${term}»`).join(", ")}.`];
}

export function buildWriterPrompt(input: WriterPromptInput): WriterPrompt {
  const { brief, licenses } = input;
  const language = input.language === "en" ? "en" : "es";
  const systemLines = [
    language === "es" ? ORIGINALITY_RULES_ES : ORIGINALITY_RULES_EN,
    "",
    SOURCE_DATA_RULES,
    "",
    `Search intent: ${brief.searchIntent}. SEO decisions must follow this intent.`,
    `Primary keyword: «${brief.primaryKeyword}». Use it naturally in the H1/lead and in at least one H2 — never keyword-stuff.`,
    "Reach at least the minimum target length in this answer: a short draft forces a full rewrite pass.",
    ...relatedTermsLine(brief.secondaryKeywords),
    ...(NEWS_TYPES.has(brief.articleType)
      ? []
      : [`Current year: ${brief.generatedAt.slice(0, 4)}. Never write a publication or "updated on" date — the destination adds it; any other date must come from the fact ledger.`]),
    "Use short readable paragraphs. Bold sparingly when useful. Use lists where useful, and the tables the structure template requires.",
    "Internal links: only use URLs provided in the brief — never invent URLs.",
    "Conclusion and FAQ only where the structure template allows them.",
  ].join("\n");

  const userLines: string[] = [];
  userLines.push("EDITORIAL BRIEF:");
  userLines.push(renderBriefForWriter(brief));
  userLines.push("");
  userLines.push(wrapUntrustedContent("fact-ledger", renderFactLedgerBlock(licenses).join("\n")));
  userLines.push("");
  userLines.push(wrapUntrustedContent("site-value", renderSiteValueBlock(input.siteValueBlocks).join("\n")));
  userLines.push("");
  userLines.push("STRUCTURE TEMPLATE:");
  userLines.push(renderStructureSpec(getStructureSpec(brief.articleType), language, input.plannedOutline, brief.articleTargets));
  userLines.push("");

  if (input.editorialGuidance && input.editorialGuidance.length > 0) {
    userLines.push("EDITORIAL PLAN GUIDANCE (structure and coverage only — it never licenses facts):");
    userLines.push(wrapUntrustedContent("editorial-plan", clampUntrustedContent(input.editorialGuidance.join("\n"), 6000)));
    userLines.push("");
  }

  if (input.previousArticle) {
    userLines.push(`PREVIOUS ARTICLE «${input.previousArticle.title}» (update it — keep its URL identity and add the new facts):`);
    userLines.push(wrapUntrustedContent("previous-article", clampUntrustedContent(input.previousArticle.bodyHtml, 6000)));
    userLines.push("");
  }
  if (input.updateDelta) {
    userLines.push("UPDATE DELTA:");
    const deltaLines: string[] = [];
    for (const changed of input.updateDelta.changedFacts) {
      deltaLines.push(`- changed [${changed.factKey}]: «${changed.before}» → «${changed.after}»`);
    }
    for (const fact of input.updateDelta.newFacts) {
      deltaLines.push(`- new fact: ${fact}`);
    }
    userLines.push(wrapUntrustedContent("update-delta", deltaLines.join("\n")));
    userLines.push("");
  }

  if (brief.contentWarnings.length > 0) {
    userLines.push("CONTENT WARNINGS (hard constraints):");
    for (const warning of brief.contentWarnings) {
      userLines.push(`- ${warning}`);
    }
    userLines.push("");
  }

  userLines.push(WRITER_OUTPUT_FORMAT);

  return {
    systemPrompt: systemLines,
    userPrompt: userLines.join("\n"),
  };
}

// ────────────────────────────────────────────────────────────── Parsing

function clampText(value: unknown, max: number): string {
  return String(value ?? "").slice(0, max).trim();
}

type RawArticleShape = {
  title?: unknown;
  h1?: unknown;
  excerpt?: unknown;
  bodyHtml?: unknown;
  seoTitle?: unknown;
  seoDescription?: unknown;
  semanticKeywords?: unknown[];
  claims?: Array<{ text?: unknown; factKey?: unknown; attributionRequired?: unknown }>;
};

/** Extract the first JSON object from a (possibly fenced/annotated) output. */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Null when the output is not the JSON envelope (truncated/malformed): callers must fail, never store raw text as the body. */
export function parseWriterOutput(raw: string): ParsedArticle | null {
  const shape = extractJsonObject(raw) as RawArticleShape | null;
  if (shape && typeof shape.bodyHtml === "string" && shape.bodyHtml.trim()) {
    const claims = Array.isArray(shape.claims)
      ? shape.claims
          .filter((claim) => claim && typeof claim.text === "string" && claim.text.trim())
          .map((claim) => ({
            text: clampText(claim.text, 300),
            factKey: typeof claim.factKey === "string" && claim.factKey.trim() ? claim.factKey.trim() : null,
            attributionRequired: claim.attributionRequired === true,
          }))
          .slice(0, 40)
      : [];
    const title = clampText(shape.title, 200) || clampText(shape.h1, 200);
    return {
      title,
      h1: clampText(shape.h1, 200) || title,
      excerpt: clampText(shape.excerpt, 300),
      bodyHtml: shape.bodyHtml.slice(0, 200_000),
      seoTitle: clampText(shape.seoTitle, 80),
      seoDescription: clampText(shape.seoDescription, 300),
      claims,
      semanticKeywords: Array.isArray(shape.semanticKeywords)
        ? shape.semanticKeywords.map((term) => clampText(term, 60)).filter(Boolean).slice(0, 8)
        : [],
    };
  }

  return null;
}
