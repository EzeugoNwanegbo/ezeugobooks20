---
name: deploy-web
description: Ship the G&D website to production at gd1.online by pushing to main, then confirm the live site serves the new commit. Use when the user says "deploy", "push to web", "ship the site", "publish", "go live", or "update gd1.online". Not for the Android or iPhone apps.
---

# Deploy the G&D website

A push to `main` is the release. It starts two things:
- **Vercel** builds and publishes the site (settings in `vercel.json`).
- **`.github/workflows/deploy.yml`** deploys all Supabase functions, builds and tests the site, then waits up to five minutes for gd1.online to serve the commit.

So a push also ships any function changes on `main`. Mention them to the user.

If the user asked to deploy, that is the go-ahead. If they only asked for a change, ask before pushing to `main`.

## Steps

1. Tell the user in a sentence what is about to go live.
2. Run `git fetch origin`, then check the branch, `git status` and the diff against `origin/main`. Other sessions push here too, so bring in new commits first. Never force-push.
3. Run `npx tsc --noEmit` and `npm run build:static` at the same time. Fix any failure your change caused before pushing. Report type errors that were there before.
4. Stage files by name. Leave out `dist/`, `.env*`, zips, logs and `node_modules`.
5. Commit with a short subject in the style of `git log`, then `git push origin main`.
6. Follow the run for this commit:
   ```
   gh run list --workflow=deploy.yml --commit "$(git rev-parse HEAD)" --limit 1
   gh run watch <run-id> --exit-status
   ```
   A new push cancels the run in progress, so push once.

## What counts as done

- `verify-live` passed. It reads the `app-build` tag on gd1.online and compares it with the commit.
- `deploy-edge-functions` really deployed. The job also passes when `SUPABASE_ACCESS_TOKEN` is missing, so look in the log for "Skip Edge Function deploy".

If `verify-live` fails while the build passed, look at the Vercel deployment for that commit.

## Report

Two or three sentences: what is live, the commit, and anything that failed or was skipped. For a failure, quote the lines that show the cause.

## Good to know

- Vercel and GitHub each hold their own copy of the `VITE_*` values. If the live site behaves differently from the CI build, compare the names set in both.
- The workflow's `hostinger-deploy` group name is left over from the old host. Hostinger no longer serves the site.
