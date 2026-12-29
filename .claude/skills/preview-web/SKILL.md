---
name: preview-web
description: Build and check the G&D production bundle locally without publishing anything. Use when the user says "preview", "test the build", "check the static build", "does it build", or wants to check the site before it goes live on gd1.online.
---

# Preview the G&D production build

This builds what Vercel builds, and publishes nothing.

1. Run `npm run build:static`. The output goes to `dist/`.
2. Start `npm run preview:static` in the background and note the address it prints.
3. If you have a browser tool, open the pages that changed at phone width (390 px) and desktop width. Tap the changed controls, reload a deep link such as `/app/library`, and read the console for errors. Without a browser tool, give the user the address and say that you have not looked at it.
4. Stop the server you started.

The local build uses `VITE_*` values from `.env`. The live site uses the ones set in Vercel, so sign-in or analytics may behave differently. Local pages still talk to whichever Supabase project `.env` names: if that is the live one, don't create, delete or send anything while testing.

Report what you checked, at which sizes, and what is broken. To publish, use `deploy-web`.
