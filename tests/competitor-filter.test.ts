import test from "node:test";
import assert from "node:assert/strict";
import { hasMeasuredOverlap, isCandidateHost } from "../src/studio/competitors/index";

const SITE = "example-guide.es";

test("messaging, social, shortener, search, app-store and cdn hosts are never competitors", () => {
  for (const host of ["wa.me", "t.me", "bit.ly", "facebook.com", "x.com", "twitter.com", "instagram.com", "youtube.com", "tiktok.com", "linkedin.com", "google.es", "google.co.uk", "apple.com", "play.google.com", "apps.apple.com", "cdn.example.net", "secure.gravatar.com"]) {
    assert.equal(isCandidateHost(host, SITE, new Set()), false, host);
  }
});

test("own domain, subdomains and blocked domains are skipped; real peers pass", () => {
  assert.equal(isCandidateHost(SITE, SITE, new Set()), false);
  assert.equal(isCandidateHost(`blog.${SITE}`, SITE, new Set()), false);
  assert.equal(isCandidateHost("peer.com", SITE, new Set(["peer.com"])), false);
  assert.equal(isCandidateHost("peer-guide.com", SITE, new Set()), true);
  assert.equal(isCandidateHost("play.peer-tv.es", SITE, new Set()), true);
});

test("verified requires measured topical overlap, not one coincidental topic", () => {
  assert.equal(hasMeasuredOverlap([], 10), false);
  assert.equal(hasMeasuredOverlap([{ sampledPages: 1 }], 10), false);
  assert.equal(hasMeasuredOverlap([{ sampledPages: 3 }, { sampledPages: 1 }], 10), true);
  assert.equal(hasMeasuredOverlap([{ sampledPages: 2 }], 2), true);
});
