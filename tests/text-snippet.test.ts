import test from "node:test";
import assert from "node:assert/strict";
import { snippet } from "../src/shared/utils/text";

test("snippet cuts at a word with an ellipsis, and leaves short text alone", () => {
  assert.equal(snippet("  Hola   mundo ", 80), "Hola mundo");
  assert.equal(snippet("Sintoniza los canales de la TDT gratis por internet", 30), "Sintoniza los canales de la…");
  assert.equal(snippet("Supercalifragilisticoespialidosoextraordinario", 10), "Supercalif…");
});
