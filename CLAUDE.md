# G&D website (gd1.online)

AI study app for medical and law students. Students upload their own textbooks; answers cite the PDF page and the book page. This repo holds the website and the Supabase backend. The phone apps live in `EzeugoNwanegbo/gandd-app`.

## How it runs
- Frontend: React 19, TanStack, Tailwind v4, built as a static Vite bundle (`npm run build:static`).
- A push to `main` goes live. Vercel publishes the site, and `.github/workflows/deploy.yml` deploys every Supabase function, then checks that gd1.online serves the new commit.
- Backend: Supabase project `ptditjhezxiwdeqqoezc`, functions in `supabase/functions/`.
- AI providers: DeepSeek, OpenAI and Gemini. The code decides which one is used where, and parts of `README.md` are out of date, so read the function before describing or changing it.

## Working with the owner
- Before you start, say in a sentence or two what you plan to do. Give a short update when you start a major new part, change the plan or run something slow.
- Use plain words and short answers. Lead with what happened and what the owner has to do.
- Finish the whole request, and report small side effects instead of stopping for them.
- Ask first before anything that is hard to undo: pushing to `main` when going live wasn't requested, `supabase db push`, deleting data, or changing secrets.
- Say what you tested and what you did not. A mocked backend or a passing type check is not a test of the real app.
- When searching code or logs, search narrowly and print only the lines you need.

## Checks
- `npx tsc --noEmit` and `npm run build:static` before pushing.
- If you touched `clerking` or `studybody`, also run the tests listed in `deploy.yml`.
- Run checks that don't depend on each other at the same time.

## Rules learned the hard way
- The app and the website share this backend. A function change must keep working for app versions already on phones.
- If a new AI provider receives student text, update `src/routes/privacy.tsx` in the same change.
- Never print, commit or paste secret values. `VITE_*` values are public.
