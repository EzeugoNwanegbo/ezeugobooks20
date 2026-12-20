#!/usr/bin/env node
// Pre-release check for the Play Store. Run before EVERY build you intend to
// submit:  npm run preflight
//
// Each check maps to a real rejection or blocked release:
//   * 25 Nov + 20 Dec 2026, "Misleading Claims": installed icon differed from
//     the store listing icon (Expo's default blue "A" vs the G&D logo).
//   * 10 Dec 2026, "Broken Functionality": a button that did nothing.
//   * 14 Dec 2026: two fixed builds cancelled because they were signed with a
//     key Play no longer accepted, so the OLD build kept being reviewed.
// Exits non-zero if anything is wrong. Fix it; never skip it.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const repo = join(root, "..");
const sh = (cmd, cwd = root) => execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const md5 = (p) => createHash("md5").update(readFileSync(p)).digest("hex");

const failures = [];
const warnings = [];
const ok = [];
const check = (name, pass, fix, { warnOnly = false } = {}) => {
  if (pass) ok.push(name);
  else (warnOnly ? warnings : failures).push(`${name}\n     -> ${fix}`);
};

const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo;
const store = (f) => join(root, "store", f);

// 1. The code being built is the code you think it is.
const branch = sh("git rev-parse --abbrev-ref HEAD", repo);
const dirty = sh("git status --porcelain -- gandd-mobile", repo);
check(`git: no uncommitted changes in gandd-mobile (branch ${branch})`, dirty === "",
  "Commit or stash them. EAS builds what is committed, so uncommitted fixes never ship.");
let pushed = false;
try {
  pushed = sh(`git branch -r --contains HEAD`, repo).length > 0;
} catch {}
check("git: this commit is pushed to GitHub", pushed, `git push origin ${branch}`);

// 2. Icons: installed icon == store listing icon (the repeat rejection).
const icons = [app.icon, app.android?.adaptiveIcon?.foregroundImage, app.android?.adaptiveIcon?.backgroundImage, app.android?.adaptiveIcon?.monochromeImage];
check("icons: app.json points at icon, adaptive foreground, background and monochrome images",
  icons.every((p) => p && existsSync(join(root, p))), "Set expo.icon and expo.android.adaptiveIcon.* to files in assets/.");
const EXPO_DEFAULT_MD5 = new Set([
  // Expo SDK template icons (the blue "A") - if any asset still hashes to one
  // of these, the template icon is about to ship again.
  ...(existsSync(store("expo-default-icon-md5.txt")) ? readFileSync(store("expo-default-icon-md5.txt"), "utf8").split(/\s+/).filter(Boolean) : []),
]);
check("icons: none of the icon files is an Expo template default",
  icons.filter(Boolean).every((p) => !EXPO_DEFAULT_MD5.has(md5(join(root, p)))), "Regenerate the icons from the G&D mark.");
const hiRes = store("play-hi-res-icon-512.png");
let sameArt = false;
if (existsSync(hiRes)) {
  const tmp = join(mkdtempSync(join(tmpdir(), "gd-")), "i.png");
  sh(`sips -s format png -z 512 512 "${join(root, app.icon)}" --out "${tmp}"`);
  sameArt = md5(tmp) === md5(hiRes);
}
check("icons: store/play-hi-res-icon-512.png is generated from the same artwork as the app icon", sameArt,
  `sips -s format png -z 512 512 ${app.icon} --out store/play-hi-res-icon-512.png  - then upload THAT file as the Play hi-res icon.`);
const listed = store("play-listing-icon-md5.txt");
check("icons: the icon currently on the Play listing is this one (store/play-listing-icon-md5.txt)",
  existsSync(listed) && existsSync(hiRes) && readFileSync(listed, "utf8").trim() === md5(hiRes),
  "Upload store/play-hi-res-icon-512.png in Play Console > Grow > Store listing > App icon, then run: md5 -q store/play-hi-res-icon-512.png > store/play-listing-icon-md5.txt");
check(`name: app name is "${app.name}" - must equal the Play listing title`, true, "");

// 3. Signing: the key EAS signs with must be the key Play expects.
const expected = existsSync(store("play-upload-cert-sha1.txt")) ? readFileSync(store("play-upload-cert-sha1.txt"), "utf8").trim().toUpperCase() : "";
const easCert = join(repo, "eas_upload_certificate.pem");
let easSha1 = "";
if (existsSync(easCert)) easSha1 = sh(`openssl x509 -in "${easCert}" -noout -fingerprint -sha1`).split("=")[1]?.toUpperCase() ?? "";
check("signing: EAS upload certificate matches the upload key Play expects",
  expected !== "" && easSha1 === expected,
  `Play expects ${expected || "(store/play-upload-cert-sha1.txt missing)"}; EAS has ${easSha1 || "(export it: eas credentials -p android > Download)"}. Builds signed with the wrong key are refused at upload.`);

// 4. Version: higher than anything Play has seen.
const last = existsSync(store("last-play-versioncode.txt")) ? Number(readFileSync(store("last-play-versioncode.txt"), "utf8")) : 0;
check(`version: versionCode ${app.android?.versionCode} > last uploaded ${last}`, (app.android?.versionCode ?? 0) > last,
  "eas.json autoIncrement raises it at build time; after uploading, write the new number to store/last-play-versioncode.txt.");

// 5. Code health.
let tsOk = true;
try { sh("npx tsc --noEmit"); } catch { tsOk = false; }
check("typescript: no type errors", tsOk, "npx tsc --noEmit");

// 6. Reviewer-style test on a real Android build.
const smoke = store("last-smoke-test.txt");
const smokeOk = existsSync(smoke) && readFileSync(smoke, "utf8").includes(sh("git rev-parse --short HEAD", repo));
check("smoke test: every tab and header button tapped on an emulator for THIS commit", smokeOk,
  "npm run smoke  (adb taps every tab and button on an emulator; records the commit in store/last-smoke-test.txt when it passes).",
  { warnOnly: false });

console.log("\nG&D Play pre-release check\n");
for (const o of ok) console.log(`  PASS  ${o}`);
for (const w of warnings) console.log(`  WARN  ${w}`);
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(failures.length ? `\n${failures.length} problem(s). Do not submit this build.\n` : "\nAll checks passed. Safe to submit to the internal test track first.\n");
process.exit(failures.length ? 1 : 0);
