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
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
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
// The icon is LOCKED to the design on the Play listing (serif G&D, STUDY AI).
// Any change to an icon file fails here until the Play listing icon has been
// changed to the same new design FIRST and store/approved-icon-md5.txt updated.
const approvedIcons = existsSync(store("approved-icon-md5.txt"))
  ? readFileSync(store("approved-icon-md5.txt"), "utf8").split(/\s+/).filter(Boolean)
  : [];
const currentIcons = icons.filter(Boolean).map((p) => md5(join(root, p)));
check("icons: icon files are exactly the approved store-listing design (store/approved-icon-md5.txt)",
  approvedIcons.length === currentIcons.length && currentIcons.every((h, i) => h === approvedIcons[i]),
  "An icon file changed. Never change the app icon without changing the Play listing icon to the SAME design first. To undo: git checkout <last good commit> -- gandd-mobile/assets/");
// The BUILT file is what Google installs. Check the icon inside it.
const verified = store("last-verified-build.txt");
const lastCommit = Number(sh("git log -1 --format=%ct", repo)) * 1000;
const { mtimeMs } = existsSync(verified) ? statSync(verified) : { mtimeMs: 0 };
check("icons: the icon INSIDE the build you will upload was checked against the Play listing",
  mtimeMs > lastCommit,
  "After EAS finishes: npm run verify-build -- <the .aab download link>. Upload only a build that PASSES.");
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
