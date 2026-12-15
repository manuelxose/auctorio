import assert from "node:assert/strict";
import test from "node:test";
import { getImageProvider, openAiImageBody } from "../src/infrastructure/ai/image";

test("OpenAI image body sends only fields the API accepts; compatible providers keep image_size/seed", () => {
  const openai = openAiImageBody("openai", "gpt-image-1", { prompt: "p", size: "1024x576", seed: 7 });
  assert.deepEqual(Object.keys(openai).sort(), ["model", "n", "prompt", "size"]);
  assert.equal(openai.size, "1536x1024");
  const other = openAiImageBody("fal", "flux", { prompt: "p", size: "1024x576", seed: 7 });
  assert.deepEqual([other.image_size, other.seed, other.response_format], ["1024x576", 7, "b64_json"]);
});

test("a downloaded image is accepted by its signature, whatever content type the server declares", async () => {
  const env = { IMAGE_PROVIDER: "siliconflow", IMAGE_API_BASE_URL: "https://images.test", IMAGE_API_KEY: "test", IMAGE_MODEL: "Tongyi-MAI/Z-Image-Turbo" };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, env);
  let file = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  globalThis.fetch = (async (url: unknown) =>
    String(url).endsWith("/v1/images/generations")
      ? Response.json({ images: [{ url: "https://files.test/1" }] })
      : new Response(new Uint8Array(file), { headers: { "content-type": "binary/octet-stream" } })) as typeof fetch;
  try {
    assert.equal((await getImageProvider().generate({ prompt: "x" })).contentType, "image/png");
    file = Buffer.from("<html>not an image</html>");
    await assert.rejects(getImageProvider().generate({ prompt: "x" }), /signature check failed/);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  }
});
