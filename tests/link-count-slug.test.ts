import test from "node:test";
import assert from "node:assert/strict";
import { countLinks, runQualityChecklist } from "../src/studio/editorial-engine/quality-checklist";
import { slugify } from "../src/studio/editorial-engine/seo-package";

// Acceptance 2026-11-18: the writer emits absolute own-site URLs, which QA counted as external (0 internal, 46 external).
test("countLinks: absolute links on the site's host (with or without www) are internal", () => {
  const html = [
    '<a href="https://guiaprogramaciontv.com/guia-canales">a</a>',
    '<a href="https://www.guiaprogramaciontv.com/peliculas-hoy/">b</a>',
    '<a href="/canal/la-1">c</a>',
    '<a href="https://www.rtve.es/play/">d</a>',
    '<a href="#faq">toc</a>',
    '<a href="mailto:x@y.z">m</a>',
  ].join("");
  assert.deepEqual(countLinks(html, "https://guiaprogramaciontv.com"), { internal: 3, external: 1 });
  // Without the site URL only relative links are internal (previous behaviour).
  assert.deepEqual(countLinks(html, null), { internal: 1, external: 3 });

  const items = runQualityChecklist({
    bodyHtml: `<p>x</p>${html}`,
    seoTitle: "",
    seoDescription: "",
    primaryKeyword: null,
    semanticKeywords: [],
    targets: null,
    cannibalizationRisk: null,
    internalLinkInventorySize: null,
    siteUrl: "https://guiaprogramaciontv.com/",
  });
  assert.equal(items.find((item) => item.key === "internal_links")?.passed, true);
  // No semantic keywords is a failure, not a pass.
  assert.equal(items.find((item) => item.key === "semantic_keywords")?.passed, false);
});

test("keywordFromTitle turns a headline into a search keyword", async () => {
  const { keywordFromTitle } = await import("../src/studio/production/plan-item");
  assert.equal(keywordFromTitle("GOYÓMETRO MEJOR DIRECCIÓN NOVEL PREMIOS GOYA 2026/2027"), "goyómetro mejor dirección novel premios goya");
  assert.equal(keywordFromTitle("Dónde ver la Champions | Guía TV"), "dónde ver la champions");
  assert.equal(keywordFromTitle("LA PELÍCULA “NO SOMOS PARTE DEL MUNDO”, PRODUCCIÓN DE ANONYMUS, EN RODAJE"), "no somos parte del mundo");
});

test("keyword checks ignore hyphens and punctuation (spiderman ≈ Spider-Man)", async () => {
  const { runVersionQaV2 } = await import("../src/studio/qa");
  const title = (value: string) => runVersionQaV2(
    { title: value, excerpt: "", bodyHtml: "<p>x</p>", seoTitle: "", seoDescription: "" },
    { imageReady: true, metadata: { primaryKeyword: "spiderman brand new day reparto" } },
  ).findings.find((finding) => finding.key === "keyword_in_title")?.passed;
  assert.equal(title("Spider-Man: Brand New Day, reparto completo"), true);
  assert.equal(title("Reparto de Brand New Day"), false);
  // Keyword words in order with short connectors between them also count.
  const comite = (value: string) => runVersionQaV2(
    { title: value, excerpt: "", bodyHtml: "<p>x</p>", seoTitle: "", seoDescription: "" },
    { imageReady: true, metadata: { primaryKeyword: "el comite risto mejide horario" } },
  ).findings.find((finding) => finding.key === "keyword_in_title")?.passed;
  assert.equal(comite("El Comité de Risto Mejide: horario, canal y dónde verlo"), true);
  assert.equal(comite("Risto Mejide presenta El Comité: canal y horario"), false);
  // In headings, the words may be spread over several H2/H3.
  const headings = (bodyHtml: string) => runVersionQaV2(
    { title: "x", excerpt: "", bodyHtml, seoTitle: "", seoDescription: "" },
    { imageReady: true, metadata: { primaryKeyword: "el comite risto mejide horario" } },
  ).findings.find((finding) => finding.key === "keyword_in_headings")?.passed;
  assert.equal(headings("<h2>Horario de El Comité hoy</h2><h2>El Comité de Risto Mejide</h2>"), true);
  assert.equal(headings("<h2>Horario de El Comité hoy</h2><h2>En qué canal verlo</h2>"), false);
});

test("checklist fails image alt when the site's criteria ask for images and there are none", async () => {
  const { resolveArticleTargets } = await import("../src/studio/editorial-engine/structure");
  const base = { bodyHtml: "<p>x</p>", seoTitle: "", seoDescription: "", primaryKeyword: null, semanticKeywords: [], cannibalizationRisk: null, internalLinkInventorySize: null };
  const alt = (targets: ReturnType<typeof resolveArticleTargets> | null) => runQualityChecklist({ ...base, targets }).find((item) => item.key === "image_alt")?.passed;
  assert.equal(alt(null), true);
  assert.equal(alt(resolveArticleTargets()), false);
});

test("slugify cuts at a word boundary within the limit", () => {
  assert.equal(slugify("Canales de televisión gratis", 60), "canales-de-television-gratis");
  const long = slugify("Audiencias de televisión del miércoles: la final de MasterChef arrasa en prime time", 60);
  assert.ok(long.length <= 60);
  assert.equal(long, "audiencias-de-television-del-miercoles-la-final-de");
  assert.equal(slugify("supercalifragilistico", 10), "supercalif");
});
