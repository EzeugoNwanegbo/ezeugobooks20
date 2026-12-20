#!/usr/bin/env node
// Reviewer-style smoke test, built on the Android SDK's own adb/uiautomator
// (no extra tools). Google rejected G&D on 10 Dec 2026 for an "unresponsive"
// button: the reviewer tapped it and the screen did not change. This does the
// same to every tappable element on every tab and reports any tap that leaves
// the screen visibly unchanged.
//
// Needs: an emulator/phone connected (adb devices), the build to test installed
// (package com.gandd.mobile) and SIGNED IN (sign in once by hand, it persists).
//   npm run smoke
// On a clean pass it writes the commit to store/last-smoke-test.txt, which the
// preflight check requires.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PKG = "com.gandd.mobile";
const SDK = process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk");
const ADB = join(SDK, "platform-tools/adb");
const root = new URL("..", import.meta.url).pathname;
// Never tap these: they change real data or end the session.
const SKIP = /delete|sign ?out|log ?out|remove|clear all|forget|unlink|report|block/i;
const WAIT_MS = 1600;

const adb = (...a) => execFileSync(ADB, a, { maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function screen() {
  // Raw RGBA frame: 16-byte header (w, h, format, colorspace) then pixels.
  const buf = adb("exec-out", "screencap");
  const w = buf.readUInt32LE(0), h = buf.readUInt32LE(4);
  return { w, h, px: buf.subarray(16) };
}
function changed(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return 1;
  const top = Math.floor(a.h * 0.05); // ignore the status bar clock
  let diff = 0, total = 0;
  for (let y = top; y < a.h; y += 4) {
    for (let x = 0; x < a.w; x += 4) {
      const i = (y * a.w + x) * 4;
      total++;
      if (Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]) > 24) diff++;
    }
  }
  return diff / total;
}
function nodes() {
  adb("shell", "uiautomator", "dump", "/sdcard/gd-ui.xml");
  const xml = adb("exec-out", "cat", "/sdcard/gd-ui.xml").toString();
  const out = [];
  for (const m of xml.matchAll(/<node [^>]*>/g)) {
    const n = m[0];
    const attr = (k) => (n.match(new RegExp(`${k}="([^"]*)"`)) || [])[1] || "";
    if (attr("package") !== PKG || attr("clickable") !== "true" || attr("enabled") !== "true") continue;
    const b = attr("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!b) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    if (x2 - x1 < 8 || y2 - y1 < 8) continue;
    const label = attr("content-desc") || attr("text") || attr("resource-id") || `(${x1},${y1})`;
    out.push({ label, x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, key: `${label}@${x1},${y1}` });
  }
  return out;
}
async function launch() {
  adb("shell", "am", "force-stop", PKG);
  adb("shell", "monkey", "-p", PKG, "-c", "android.intent.category.LAUNCHER", "1");
  await sleep(6000);
}
const foreground = () => adb("shell", "dumpsys", "window").toString().match(/mCurrentFocus=.*?(\S+)\//)?.[1] === PKG;

async function main() {
  const devices = adb("devices").toString().split("\n").slice(1).filter((l) => l.includes("\tdevice"));
  if (!devices.length) throw new Error("No emulator or phone connected (adb devices).");
  if (!adb("shell", "pm", "list", "packages", PKG).toString().includes(PKG)) throw new Error(`${PKG} is not installed.`);

  await launch();
  const home = nodes();
  // Bottom tabs: clickable elements in the lowest 12% of the screen.
  const { h } = screen();
  const tabs = home.filter((n) => n.y > h * 0.88);
  const problems = [];
  const tested = new Set();
  const visit = tabs.length ? tabs : [null];

  for (const tab of visit) {
    await launch();
    if (tab) { adb("shell", "input", "tap", String(tab.x), String(tab.y)); await sleep(WAIT_MS); }
    const here = nodes();
    for (const n of here) {
      if (tested.has(n.key) || SKIP.test(n.label)) continue;
      tested.add(n.key);
      const before = screen();
      adb("shell", "input", "tap", String(n.x), String(n.y));
      await sleep(WAIT_MS);
      if (!foreground()) { await launch(); if (tab) { adb("shell", "input", "tap", String(tab.x), String(tab.y)); await sleep(WAIT_MS); } continue; }
      const d = changed(before, screen());
      const where = tab ? tab.label : "home";
      if (d < 0.002) problems.push(`[${where}] "${n.label}" - tapping it changed nothing on screen`);
      else console.log(`  ok  [${where}] ${n.label}`);
      // Back to the tab's starting state for the next element.
      adb("shell", "input", "keyevent", "4");
      await sleep(700);
      if (!foreground()) { await launch(); }
      if (tab) { adb("shell", "input", "tap", String(tab.x), String(tab.y)); await sleep(WAIT_MS); }
    }
  }

  console.log(`\nTapped ${tested.size} elements across ${visit.length} tab(s).`);
  if (problems.length) {
    console.log(`\n${problems.length} unresponsive element(s) - this is what Google rejects:\n`);
    for (const p of problems) console.log(`  FAIL ${p}`);
    process.exit(1);
  }
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).toString().trim();
  writeFileSync(join(root, "store/last-smoke-test.txt"), `${commit} passed ${new Date().toISOString()} (${tested.size} elements)\n`);
  console.log("\nAll elements responded. Recorded in store/last-smoke-test.txt.");
}
main().catch((e) => { console.error(`smoke test could not run: ${e.message}`); process.exit(2); });
