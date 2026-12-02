// Rewrite slots, Crawl4AI listing links and source-article statements: pure parts, no network or database.

import assert from "node:assert/strict";
import test from "node:test";
import { rewriteSlotCount } from "../src/studio/plan-rewrites";
import { extractMarkdownLinks } from "../src/studio/adapters/htmllist";
import { textStatements } from "../src/studio/production/plan-item";
import { scrapeSource } from "../src/infrastructure/scraping";
import { parseRssItems } from "../src/studio/adapters/rss";

test("rewriteSlotCount: share of slots, never all of them", () => {
  assert.equal(rewriteSlotCount(10, 0), 0);
  assert.equal(rewriteSlotCount(10, 20), 2);
  assert.equal(rewriteSlotCount(10, 100), 9);
  assert.equal(rewriteSlotCount(1, 100), 0);
  assert.equal(rewriteSlotCount(3, 50), 2);
});

test("extractMarkdownLinks: same-site article links, navigation dropped", () => {
  const markdown = [
    "[Inicio](https://cine.example.com/)",
    "[Estrenos](https://cine.example.com/estrenos)",
    "![poster](https://cine.example.com/img/a.jpg)",
    "[Dune tres llega a los cines en marzo](https://cine.example.com/noticias/dune-tres-marzo)",
    "[Dune tres llega a los cines en marzo](https://cine.example.com/noticias/dune-tres-marzo)",
    "[La nueva serie de HBO ya tiene fecha](/series/nueva-serie-hbo-fecha)",
    "[Un enlace externo con título largo](https://otro.example.org/noticias/algo-largo)",
  ].join("\n");
  const items = extractMarkdownLinks(markdown, "https://cine.example.com/estrenos");
  assert.deepEqual(items.map((item) => item.title), ["Dune tres llega a los cines en marzo", "La nueva serie de HBO ya tiene fecha"]);
  assert.equal(items[1].canonicalUrl?.startsWith("https://cine.example.com/series/nueva-serie-hbo-fecha"), true);
});

test("textStatements: paragraphs become bounded statements, markdown stripped", () => {
  const text = "# Título\n\nLa película se estrena el 12 de marzo en todos los cines de España, según la distribuidora.\n\n[Leer más](https://x.example.com/a) corto\n\n" + "a".repeat(500);
  const statements = textStatements(text, 5);
  assert.equal(statements[0], "La película se estrena el 12 de marzo en todos los cines de España, según la distribuidora.");
  assert.ok(statements.every((statement) => statement.length <= 400));
  assert.equal(statements.length, 2);
});

test("scrapeSource crawl4ai: uses the injected extractor before any fetch", async () => {
  const items = await scrapeSource({
    sourceType: "crawl4ai",
    sourceRef: "https://93.184.216.34/noticia",
    extract: async () => ({ text: "  Texto completo del artículo.  ", title: "Noticia" }),
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].content, "Texto completo del artículo.");
  assert.equal(items[0].metadata?.extractor, "crawl4ai");
});

test("parseRssItems: HTML entities in feed titles are decoded", () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>&#8220;EL DIRECTOR&#8221;, n&#186;1 en taquilla &amp; m&#225;s</title><link>https://cine.example.com/noticias/el-director</link></item></channel></rss>`;
  assert.equal(parseRssItems(xml, "https://cine.example.com/feed", 5)[0].title, "\u201cEL DIRECTOR\u201d, nº1 en taquilla & más");
});