#!/usr/bin/env node
// Checks the icon INSIDE a finished build (.aab or .apk), not the source files.
// Version 24 was rejected because it was built from a copy of the code that
// still had Expo's placeholder icon, even though the right icon existed
// elsewhere. Only the built file shows what the phone will show.
//   npm run verify-build -- <path-or-url to .aab/.apk>
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const arg = process.argv[2];
if (!arg) {
  console.error("Usage: npm run verify-build -- <path or https URL of the .aab/.apk>");
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), "gd-build-"));
let file = arg;
if (/^https:\/\//.test(arg)) {
  file = join(work, arg.endsWith(".apk") ? "build.apk" : "build.aab");
  execFileSync("curl", ["-sSL", "-o", file, arg]);
}
if (!existsSync(file)) throw new Error(`No such file: ${file}`);

// Find the launcher foreground in the build. An .aab keeps readable paths; an
// .apk renames resources (res/5c.webp), so ask aapt2 which file it is.
const list = execFileSync("unzip", ["-Z1", file], { maxBuffer: 64 * 1024 * 1024 }).toString().split("\n");
let fg = list
  .filter((p) => /mipmap-[a-z]*dpi[^/]*\/ic_launcher_foreground\.(webp|png)$/.test(p))
  .sort((a, b) => (b.includes("xxxhdpi") ? 1 : 0) - (a.includes("xxxhdpi") ? 1 : 0))[0];
if (!fg) {
  const sdk = process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk");
  const bt = join(sdk, "build-tools");
  const aapt2 = existsSync(bt) ? join(bt, readdirSync(bt).sort().pop(), "aapt2") : "aapt2";
  const dump = execFileSync(aapt2, ["dump", "resources", file], { maxBuffer: 256 * 1024 * 1024 }).toString();
  const block = dump.split("mipmap/ic_launcher_foreground")[1]?.split("resource 0x")[0] ?? "";
  fg = (block.match(/\(xxxhdpi\) \(file\) (\S+)/) || block.match(/\(xxhdpi\) \(file\) (\S+)/) || [])[1];
}
if (!fg) {
  console.error("FAIL  no launcher icon found in the build");
  process.exit(1);
}
const out = join(work, "x");
execFileSync("unzip", ["-q", "-o", file, fg, "-d", out]);

// Compare the LOGO, not the canvas: crop each icon to the box around what is
// drawn, scale that to 48x48, then compare colour where either has ink. This
// ignores the logo being a little bigger or smaller inside the icon, but a
// different logo (Expo's "A", another design) differs a lot.
const S = 192;
function thumb(src, name) {
  const bmp = join(work, `${name}.bmp`);
  execFileSync("sips", ["-s", "format", "bmp", "-z", String(S), String(S), src, "--out", bmp], { stdio: "ignore" });
  const b = readFileSync(bmp);
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), h = Math.abs(hRaw), bpp = b.readUInt16LE(28) / 8;
  const rowLen = Math.ceil((w * bpp) / 4) * 4;
  const at = (x, y) => {
    const row = hRaw > 0 ? h - 1 - y : y;
    const i = off + row * rowLen + x * bpp;
    const a = bpp === 4 ? b[i + 3] / 255 : 1; // transparent = white background
    return [2, 1, 0].map((c) => b[i + c] * a + 255 * (1 - a));
  };
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (drawn(at(x, y))) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (x1 < 0) return { px: [], aspect: 0 };
  const N = 48, px = [];
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++)
      px.push(at(Math.round(x0 + ((x1 - x0) * i) / (N - 1)), Math.round(y0 + ((y1 - y0) * j) / (N - 1))));
  return { px, aspect: (x1 - x0 + 1) / (y1 - y0 + 1) };
}
function drawn(p) { return p[0] + p[1] + p[2] < 3 * 235; }
const diff = (A, B) => {
  if (!A.px.length || !B.px.length) return 255;
  let sum = 0, n = 0;
  for (let i = 0; i < A.px.length; i++) {
    const a = A.px[i], b = B.px[i];
    if (!drawn(a) && !drawn(b)) continue;
    n++;
    sum += (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
  }
  const shape = Math.abs(Math.log(A.aspect / B.aspect)) * 100; // different proportions = different logo
  return (n ? sum / n : 0) + shape;
};
const built = thumb(join(out, fg), "built");
// Reference = the icon Google has on the store listing (from its own email).
const approved = thumb(join(root, "store/google-listing-icon-2026-12-20.png"), "approved");
const expoDefault = existsSync(join(root, "store/expo-default-foreground.png"))
  ? thumb(join(root, "store/expo-default-foreground.png"), "expo")
  : null;

const dApproved = diff(built, approved);
const dExpo = expoDefault ? diff(built, expoDefault) : Infinity;
const LIMIT = 40; // new branch icon ~26; Expo placeholder ~115; copper tile ~220
const ok = dApproved < LIMIT && dApproved * 2 < dExpo;
console.log(`build: ${arg}`);
console.log(`icon in build: ${fg}`);
console.log(`difference from the Play listing icon: ${dApproved.toFixed(1)} (must be < 40)`);
if (expoDefault) console.log(`difference from Expo placeholder:  ${dExpo.toFixed(1)}`);
const preview = join(root, "store/last-verified-build-icon.png");
execFileSync("sips", ["-s", "format", "png", join(out, fg), "--out", preview], { stdio: "ignore" });
console.log(`saved what the phone will show: store/last-verified-build-icon.png`);
if (!ok) {
  console.log("\nFAIL  this build's icon is NOT the approved G&D icon. Do not upload it.\n");
  process.exit(1);
}
writeFileSync(join(root, "store/last-verified-build.txt"), `${arg}\nverified ${new Date().toISOString()} diff=${dApproved.toFixed(1)}\n`);
console.log("\nPASS  the build shows the approved G&D icon.\n");
