---
name: deploy-edge-functions
description: Deploy one or more of G&D's Supabase Edge Functions (chat, studybody, last-minute, clerking, embed and others) to the live project without shipping the website, or check why a function is failing live. Use when the user says "deploy the function", "push the edge function", "update the chat backend", or "deploy supabase functions".
---

# Deploy Supabase Edge Functions

Project ref: `ptditjhezxiwdeqqoezc`

A push to `main` already deploys every function through `deploy.yml`. Use this skill to ship a function on its own, or when that job was skipped or failed.

These functions serve the website and the phone apps, so a bad deploy breaks both at once.

## Steps

1. Find what changed: `git diff --name-only origin/main -- supabase/functions`. If `_shared/` changed, find every function that imports the changed file and deploy those too.
2. Run the matching tests. They don't depend on each other, so run them together:
   ```
   node --test supabase/functions/clerking/contract.test.mjs
   node scripts/test-clerking-edge.cjs
   node --test supabase/functions/studybody/question-quality.test.mjs
   node scripts/test-question-generation.cjs
   ```
3. Deploy each changed function:
   ```
   npx supabase functions deploy <name> --project-ref ptditjhezxiwdeqqoezc
   ```
   Functions are the folders in `supabase/functions/`, except `_shared`. Keep the `verify_jwt` values in `supabase/config.toml`: `embed-backfill` is off on purpose and checks its own token.
4. If the CLI is not signed in, ask the user to run `npx supabase login` themselves.

## Check it works

Send the browser's preflight request and expect a 2xx status:
```
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS \
  -H 'Origin: https://gd1.online' -H 'Access-Control-Request-Method: POST' \
  https://ptditjhezxiwdeqqoezc.supabase.co/functions/v1/<name>
```
A 404 means it is not deployed. A 2xx only proves that it is reachable, so also try the feature in the app or read the function's logs, and say which you did.

## Secrets

Functions read their keys from Supabase, not `.env`. To see which names the code expects:
```
git grep -hoE 'env\.get\("[A-Z_0-9]+"\)' -- supabase/functions | sort -u
npx supabase secrets list --project-ref ptditjhezxiwdeqqoezc
```
Ask the user to set values themselves, in the Supabase dashboard or their own terminal, so that keys never appear in the chat.

## Leave alone unless asked

- `npx supabase db push`: it changes the live database.
- `extract-image`: an older function that the push to `main` still deploys.

## Report

Which functions went live, how you checked each one, and what is still untested.
