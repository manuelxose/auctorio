import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { stripImageMetadata } from "../src/infrastructure/storage/image-processing";
import { parseYoutubeOrganic } from "../src/infrastructure/seo/dataforseo";
import { colorName, imageScenePrompt, NEUTRAL_SCENE, infographicPrompt, infographicSection, inlineImagePrompt, insertYoutube, imageStylePrompt, readImageScene, readVisualSettings, youtubeCandidates } from "../src/studio/editorial-engine/visuals";
import { resolveArticleTargets, resolveVisualSettings } from "../src/studio/editorial-engine/structure";
import { inlineAlt } from "../src/studio/inline-images";
import { comparesOptions } from "../src/studio/editorial-engine/quality-checklist";
import { sanitizeEditorialHtml } from "../src/studio/html-sanitizer";

test("M6 metadata: EXIF/XMP are gone after re-encoding (JPEG and PNG); unknown bytes are kept", async () => {
  const base = sharp({ create: { width: 32, height: 32, channels: 3, background: "#336699" } });
  const jpeg = await base.clone().jpeg().withMetadata({ exif: { IFD0: { Software: "AI generator", Copyright: "c2pa" } } }).toBuffer();
  assert.ok((await sharp(jpeg).metadata()).exif, "fixture carries EXIF");
  const cleanJpeg = await stripImageMetadata(jpeg);
  assert.equal(cleanJpeg.stripped, true);
  const meta = await sharp(cleanJpeg.bytes).metadata();
  assert.equal(meta.exif, undefined);
  assert.equal(meta.xmp, undefined);
  assert.equal(meta.format, "jpeg");

  const png = await base.clone().png().withMetadata({ exif: { IFD0: { Software: "AI generator" } } }).toBuffer();
  const cleanPng = await stripImageMetadata(png);
  assert.equal((await sharp(cleanPng.bytes).metadata()).exif, undefined);
  assert.equal((await sharp(cleanPng.bytes).metadata()).format, "png");

  const junk = Buffer.from("not an image");
  assert.deepEqual(await stripImageMetadata(junk), { bytes: junk, stripped: false });
});

test("M6 visuals settings: validated, stored next to the targets, ignored by target resolution", () => {
  const visuals = readVisualSettings({ coverStyle: "cartoon", bodyStyle: "media_library", infographic: true, imageInstructions: "  sin personas ", youtube: { enabled: true, channelOnly: true, channelUrl: "https://www.youtube.com/@guiatv" } });
  assert.equal(visuals.coverStyle, "realistic");
  assert.equal(visuals.bodyStyle, "media_library");
  assert.equal(visuals.imageInstructions, "sin personas");
  assert.deepEqual(visuals.youtube, { enabled: true, channelOnly: true, channelUrl: "https://www.youtube.com/@guiatv", approved: [] });
  assert.deepEqual(readVisualSettings({ youtube: { approved: [{ id: "abcdefghijk", title: " Mi  vídeo " }, { id: "bad", title: "x" }, { id: "ABCDEFGHIJK" }, "x"] } }).youtube.approved, [{ id: "abcdefghijk", title: "Mi vídeo" }]);
  assert.equal(readVisualSettings({ youtube: { enabled: true, channelOnly: true, channelUrl: "https://evil.com/@x" } }).youtube.channelOnly, false);
  assert.equal(resolveVisualSettings({ visuals: { infographic: true } }).infographic, true);
  assert.equal(resolveVisualSettings(null).infographic, false);
  assert.ok(!("visuals" in resolveArticleTargets({ visuals: { infographic: true } })));
  assert.match(imageStylePrompt("illustration", "sin personas"), /2D vector editorial illustration[\s\S]*Not a photograph[\s\S]*Site image instructions: sin personas/);
  assert.equal(imageStylePrompt("media_library", ""), "");
});

test("M6 infographic: only a section with steps or a comparison qualifies", () => {
  const body = "<p>Intro</p><h2>Qué es</h2><p>Texto.</p><h2>Cómo sintonizar</h2><ol><li>Pulsa Menú</li><li>Busca canales</li></ol><h2>FAQ</h2>";
  assert.deepEqual(infographicSection(body), { index: 1, heading: "Cómo sintonizar", text: "Pulsa Menú · Busca canales" });
  assert.equal(infographicSection("<h2>A</h2><p>b</p>"), null);
  assert.match(infographicPrompt("Cómo sintonizar", "Pulsa Menú · Busca canales", "es"), /^Editorial infographic[\s\S]*Pulsa Menú[\s\S]*Spanish/);
});

test("body images name a section only when it can be depicted", () => {
  assert.match(inlineImagePrompt("Cómo sintonizar"), /illustrates the section "Cómo sintonizar"/);
  for (const section of ["Conclusión", "Conclusiones", "Preguntas frecuentes sobre el Club Kid", "FAQ"]) {
    const prompt = inlineImagePrompt(section);
    assert.ok(!prompt.includes(section), section);
    assert.match(prompt, /one real object or place.*No text/);
  }
});

test("M6 colours: a hex code becomes a word, so the model cannot paint it", () => {
  const named = { "#1ed760": "green", "#121212": "black", "#ffffff": "white", "#808080": "grey", "#ff0000": "red", "#ff0040": "pink", "#ff8800": "orange", "#ffee00": "yellow", "#0055ff": "blue", "#8000ff": "purple", "#00cccc": "turquoise" };
  for (const [hex, name] of Object.entries(named)) assert.equal(colorName(hex), name, hex);
});

test("M6 scene: abstract sections are not named, and only a plain sentence is accepted", () => {
  assert.match(imageScenePrompt("Crawlers", "<p>Arañas en un edificio</p>", "De qué trata"), /section: De qué trata[^]*Arañas en un edificio/);
  for (const section of ["Fuentes", "Lecturas recomendadas", "Preguntas frecuentes", null]) {
    assert.match(imageScenePrompt("Crawlers", "", section), /one detail of the subject/);
  }
  const scene = "A dim apartment corridor with cobwebs on the ceiling and one flickering lamp.";
  assert.equal(readImageScene(`"${scene}"`), scene);
  for (const bad of ["", "ok", '{"title":"Crawlers, la película de terror del año"}', "<h1>Crawlers, la película de terror</h1>", "x".repeat(500)]) {
    assert.equal(readImageScene(bad), null);
  }
});

test("scene: clapperboards, posters, masks and cartoon figures are refused", () => {
  for (const bad of [
    "A masked figure in a red and blue suit clings to a brick wall in a New York alley at dusk.",
    "A close-up of a weathered film camera viewfinder and a clapperboard on a wooden table in Madrid.",
    "A Spanish living room today, a blue animated cat figure on a sofa beside a bowl of popcorn.",
    "A close-up of a small clay stop-motion sheep standing beside a carved pumpkin on wet grass.",
    "A dim cinema lobby with a framed movie poster and a velvet rope under warm light.",
  ]) assert.equal(readImageScene(bad), null, bad);
  assert.equal(readImageScene("A man in a dark suit waits on a stone bridge in a Spanish town at dusk."), "A man in a dark suit waits on a stone bridge in a Spanish town at dusk.");
  assert.equal(readImageScene(NEUTRAL_SCENE), NEUTRAL_SCENE);
});

test("M6 YouTube: parsed from the SERP, channel filter, one no-JS figure before the second H2", () => {
  const body = {
    status_code: 20000,
    cost: 0.002,
    tasks: [{ status_code: 20000, result: [{ items: [
      { type: "youtube_channel", title: "x" },
      { type: "youtube_video", video_id: "abcdefghijk", title: "Cómo ver la TDT", channel_name: "Tech", channel_url: "https://www.youtube.com/@tech" },
      { type: "youtube_video", video_id: "ABCDEFGHIJK", title: "TDT en casa", channel_name: "GuíaTV", channel_url: "https://www.youtube.com/@guiatv" },
      { type: "youtube_video", video_id: "short", title: "bad id" },
    ] }] }],
  };
  const { videos, costUsd } = parseYoutubeOrganic(body);
  assert.equal(costUsd, 0.002);
  assert.deepEqual(videos.map((video) => video.id), ["abcdefghijk", "ABCDEFGHIJK"]);
  const ids = (channelOnly: boolean, channelUrl: string) => youtubeCandidates(videos, { channelOnly, channelUrl }).map(({ id }) => id);
  assert.deepEqual(ids(false, ""), ["abcdefghijk", "ABCDEFGHIJK"]);
  assert.deepEqual(ids(true, "https://www.youtube.com/@guiatv"), ["ABCDEFGHIJK"]);
  assert.deepEqual(ids(true, "https://www.youtube.com/@other"), []);

  const html = insertYoutube("<p>i</p><h2>Uno</h2><p>a</p><h2>Dos</h2><p>b</p>", videos[0]);
  assert.ok(html.indexOf('data-block="youtube"') > html.indexOf("Uno") && html.indexOf('data-block="youtube"') < html.indexOf("Dos"));
  assert.equal(insertYoutube(html, videos[1]), html, "once per article");
  const clean = sanitizeEditorialHtml(html);
  assert.match(clean, /<figure data-block="youtube"><a href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk" rel="noopener noreferrer"><img src="https:\/\/i\.ytimg\.com\/vi\/abcdefghijk\/hqdefault\.jpg" alt="Cómo ver la TDT"/);
  assert.ok(!/<iframe|<script/.test(clean));
});

test("M6 alt and M3 comparison rule", () => {
  assert.equal(inlineAlt("Cómo ver la TDT por internet", "ver la tdt"), "Cómo ver la TDT por internet");
  assert.equal(inlineAlt("Qué canales hay", "canales gratis"), "Qué canales hay: canales gratis");
  assert.equal(inlineAlt("", "canales gratis"), "canales gratis");
  assert.equal(comparesOptions("mejores plataformas de streaming", ""), true);
  assert.equal(comparesOptions("qué es la tdt", "<h2>Precios de cada opción</h2>"), true);
  assert.equal(comparesOptions("qué es la tdt", "<h2>Historia</h2>"), false);
});
