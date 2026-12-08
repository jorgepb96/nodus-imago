// SVG download badges for the README table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { badgeFiles, writeBadges } from "../scripts/download-badges.mjs";

const counts = {
  total: 571,
  installers: { macosArm64: 151, macosIntel: 69, windows: 65, linuxDeb: 90, linuxRpm: 87, linuxAppImage: 109 },
  latest: {
    total: 17,
    version: "v0.13.2",
    installers: { macosArm64: 4, macosIntel: 0, windows: 6, linuxDeb: 2, linuxRpm: 2, linuxAppImage: 3 },
  },
};

test("every README badge has an SVG file", () => {
  const files = badgeFiles(counts);
  for (const name of [
    "downloads.svg",
    "total.svg",
    "total-latest.svg",
    "macos-arm64.svg",
    "macos-arm64-latest.svg",
    "macos-intel.svg",
    "macos-intel-latest.svg",
    "windows.svg",
    "windows-latest.svg",
    "linux-deb.svg",
    "linux-deb-latest.svg",
    "linux-rpm.svg",
    "linux-rpm-latest.svg",
    "linux-appimage.svg",
    "linux-appimage-latest.svg",
  ])
    assert.match(files.get("badges/" + name) ?? "", /^<svg /, name);
  assert.equal(files.size, 15);
});

test("flat-square badges show their counter with the table colours", () => {
  const files = badgeFiles(counts);
  assert.match(files.get("badges/macos-arm64.svg")!, /<title>151<\/title>/);
  assert.match(files.get("badges/macos-intel-latest.svg")!, /<title>0<\/title>/);
  assert.match(files.get("badges/total.svg")!, /<title>571<\/title>/);
  assert.match(files.get("badges/total-latest.svg")!, /<title>17<\/title>/);
  for (const name of ["macos-arm64.svg", "total.svg", "total-latest.svg"]) {
    const svg = files.get("badges/" + name)!;
    assert.match(svg, /height="20"/);
    assert.match(svg, /fill="#374151"/);
  }
});

test("the header badge keeps the for-the-badge style", () => {
  const svg = badgeFiles(counts).get("badges/downloads.svg")!;
  assert.match(svg, /<title>DOWNLOADS: 571<\/title>/);
  assert.match(svg, />DOWNLOADS</);
  assert.match(svg, />571</);
  assert.match(svg, /height="28"/);
  assert.match(svg, /fill="#555"/);
  assert.match(svg, /font-weight="bold"/);
});

test("missing counters render as zero instead of breaking the badge", () => {
  const files = badgeFiles({});
  assert.match(files.get("badges/total.svg")!, /<title>0<\/title>/);
  assert.match(files.get("badges/downloads.svg")!, /<title>DOWNLOADS: 0<\/title>/);
});

test("writeBadges writes every file below the stats folder", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "download-badges-"));
  try {
    const names = await writeBadges(folder, counts);
    assert.equal(names.length, 15);
    for (const name of names) assert.match(await readFile(path.join(folder, name), "utf8"), /^<svg /);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
