# G&D Design

<!-- 2026-12-10. Visual world CHOSEN: light = "Study Desk", dark = "Night Ward".
     Full phone preview of all 21 screens: design-preview/index.html
     (shared tokens in design-preview/system/gd.css). Read with PRODUCT.md. -->

## North star

A study desk where the student's own material is always in view: every answer points at the
page it came from, and the phone is a first-class desk, not a shrunken one.

## Visual world

One system, two modes. The student picks, or it follows the phone.

| | Light · Study Desk (default) | Dark · Night Ward |
|---|---|---|
| Background / surface | `#f3eee5` / `#fbf8f2` | `#0e0d0c` / `#181715` |
| Wash (chips, pressed) | `#ece2d3` | `#24221f` |
| Ink / secondary / placeholder | `#1f1b16` / `#5b5246` / `#6f6556` | `#ebe3d4` / `#a99f8d` / `#9a907f` |
| Accent (bronze) | `#7c5a32` | `#c2a17a` |
| Highlight (cited passage) | `#f1dfae` | bronze at 28% |
| Answer face | Newsreader serif 18/1.6 | Hanken Grotesk 16/1.6 (no serif at night) |

Law swaps the accent to `#5a4f86` / `#aea3e0` and tightens radius to 8px; nothing else changes.

## Navigation (phone)

Bottom tab bar, five slots, always in thumb reach: **Chat · Library · Practice · Last Minute ·
More**. More holds the profile summary (streak, points, cookies), History, Patient clerking,
Leaderboard, Friends, Battles, Battle Royale, Personalize, Feedback, guide replay, Admin and
sign out. Full-screen flows (practice question, results, Battle Royale setup, clerking) hide the
tab bar and show a close/back button plus a pinned primary action. Desktop keeps a sidebar with
the same order.

## Fixed brand

- G&D wordmark in Varsity, wordmark only. Never on headings or UI.
- Discipline via `:root[data-discipline]`. Medicine and law change **one accent hue and the
  answer's structure**, not the whole palette: medicine reads Mechanism → Clinical → Exam angle;
  law reads Issue → Rule → Application → Conclusion.
- One accent. `--primary`, `--accent` and `--coral` collapse into a single token.

## Phone-first layout

- Design at 390×844, verify at 360×740. No horizontal overflow at 360.
- Header is one line, ≤ 56px plus safe area: wordmark or page title, cookie meter, at most two actions. No taglines. (An exam countdown needs an exam-date field the app does not have yet.)
- Composer is pinned to the bottom inside the thumb zone and carries answer style + source
  scope; nothing the student needs mid-answer lives in the top third.
- Touch targets ≥ 44×44. Small chips (citations) extend their hit area with a pseudo-element.
- Inputs are 16px so iOS does not zoom on focus. Use `100dvh` and `env(safe-area-inset-*)`.
- Source detail opens as a bottom sheet on phone (≤ 80dvh, grab handle, scrim, Esc and tap-out
  to close, focus moved into it) and as a side panel at ≥ 1024px.
- Body measure 65–75ch on desktop; the thread centres at max 680px.

## Citations are the product

- Every grounded claim ends in a tappable source reference showing document and page.
- The source view shows the passage highlighted on its page, with two actions: **Test me**
  and **Open page**.
- General-knowledge answers say so in the answer meta line; they never borrow citation styling.

## Motion

- UI transitions 150–250ms, `cubic-bezier(0.23, 1, 0.32, 1)`; sheets 420ms
  `cubic-bezier(0.32, 0.72, 0, 1)`. Never `ease-in`, never `transition: all`.
- Press feedback `scale(0.94–0.97)` on buttons and chips.
- Nothing animates in response to keyboard shortcuts.
- Streaming text must not reflow content above the cursor.
- Celebrations (rank-up, streak, unlocks) are the only loud moments, one per event.
- `prefers-reduced-motion: reduce` removes movement, keeps opacity.

## Type rules

- UI: Hanken Grotesk 400/500/600/700. Body text stays 400; hierarchy from size and ink, not
  blanket bold.
- Monospace (JetBrains Mono) only for data: page numbers, counts, timers.
- Tracking floor -0.025em on display; `text-wrap: balance` on headings, `pretty` on prose.

## Contrast

Body and placeholder text ≥ 4.5:1, large text ≥ 3:1, in both light and dark, in both
disciplines.

## Bans (from Impeccable's craft floor, applied here)

Eyebrow labels above headings, gradient text, decorative glass, colored side borders on cards,
hero-metric tiles, emoji as icons (use Material Symbols), invented testimonials or numbers.
