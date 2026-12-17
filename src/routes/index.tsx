import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth-context";
import { isNativeApp } from "@/lib/native";
import { signInWithGoogleNative } from "@/lib/native-auth";
import "@/components/landing-page.css";
import "@/components/landing-redesign.css";
import { BrandLogo } from "@/components/brand-mark";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "G&D — less searching, more clarity" },
      {
        name: "description",
        content:
          "Bring your textbooks, notes and slides together. Ask questions grounded in your material and practise with exam-style questions on G&D.",
      },
    ],
  }),
  component: Landing,
});

const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@300;400;500;600&family=Source+Serif+4:wght@400;600&family=IBM+Plex+Mono:wght@500&display=swap";

function NavAction() {
  const { user } = useAuth();
  return user ? (
    <Link to="/app/chat" className="gd-home-button gd-home-button-small">
      Open workspace <ArrowRight size={15} aria-hidden="true" />
    </Link>
  ) : (
    <Link to="/auth" search={{ mode: "signin" }} className="gd-home-nav-signin">
      Sign in <ArrowRight size={15} aria-hidden="true" />
    </Link>
  );
}

function AuthCard() {
  const { user } = useAuth();
  const [googleBusy, setGoogleBusy] = useState(false);

  const handleGoogle = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    try {
      if (isNativeApp()) {
        // Embedded webviews must use the system browser and native deep link.
        await signInWithGoogleNative();
        setGoogleBusy(false);
        return;
      }
      const { supabase } = await import("@/integrations/supabase/client");
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth` },
      });
      if (error) throw error;
      // Restore the button if a blocked or interrupted redirect leaves us here.
      window.setTimeout(() => {
        setGoogleBusy(false);
        toast.error("Google sign-in did not open. Check your connection and try again.");
      }, 6000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Google sign-in failed");
      setGoogleBusy(false);
    }
  };

  if (user) {
    return (
      <div className="gd-home-auth">
        <Link to="/app/chat" className="gd-home-button gd-home-button-block">
          Back to your workspace <ArrowRight size={18} aria-hidden="true" />
        </Link>
        <p className="gd-home-auth-note">Your next good study session starts here.</p>
      </div>
    );
  }

  return (
    <div className="gd-home-auth">
      <button
        type="button"
        className="gd-home-button gd-home-google"
        onClick={handleGoogle}
        disabled={googleBusy}
        aria-busy={googleBusy}
      >
        {googleBusy ? <span className="gd-home-spinner" aria-hidden="true" /> : <GoogleMark />}
        {googleBusy ? "Opening Google…" : "Get started with Google"}
        {!googleBusy && <ArrowRight size={17} aria-hidden="true" />}
      </button>
      <Link to="/auth" search={{ mode: "signup" }} className="gd-home-email">
        Prefer email?{" "}
        <span>
          Start here <ArrowRight size={13} aria-hidden="true" />
        </span>
      </Link>
      <p className="gd-home-auth-note">
        By continuing, you agree to our <Link to="/privacy">Privacy Policy</Link>.
      </p>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg className="gd-google-mark" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

// Real limits, from the code (redesign phase 4: no invented numbers).
// Uploads have no page cap, only a file-size cap (MAX_UPLOAD_BYTES in the
// library page). Everyone gets 10 credits a day and a question costs one
// (cookie_daily_base() in 20261009120000_strict_ai_usage_limits.sql).
const UPLOAD_LIMIT_LABEL = "500 MB";
const FREE_QUESTIONS_PER_DAY = 10;

// Example material for the demo card. The book names are generic on purpose:
// these are illustrations, not quotes from a real edition.
const DEMO = [
  {
    label: "Medicine",
    q: "Why does heart failure cause ankle swelling?",
    a: "The heart pumps less, so the kidneys sense too little filling and hold on to salt and water. Pressure in the veins rises and fluid settles in the lowest parts of the body, like the ankles.",
    page: "PDF page 455",
    sub: "Book page 434 · your medicine textbook",
    file: "MEDICINE TEXTBOOK · CH. 14",
    head: "Oedema in cardiac failure.",
    pre: "Reduced effective arterial filling is the primary problem.",
    hl: "The renin–angiotensin–aldosterone system and renal sympathetic drive cause sodium and water retention,",
    post: "which raises venous pressure and leads to dependent oedema.",
  },
  {
    label: "Law",
    q: "What makes a contract legally binding?",
    a: "Five things together: an offer, an unconditional acceptance, consideration, an intention to create legal relations, and parties with capacity. If one is missing, there is no contract.",
    page: "PDF page 212",
    sub: "Book page 198 · your contract law textbook",
    file: "CONTRACT LAW · CH. 3",
    head: "Formation.",
    pre: "Agreement alone is not enough.",
    hl: "A binding contract needs an offer, an unqualified acceptance, consideration and an intention to create legal relations,",
    post: "between parties with capacity to contract.",
  },
  {
    label: "Pharmacology",
    q: "Where do loop diuretics act?",
    a: "In the thick ascending limb of the loop of Henle. They block the Na⁺/K⁺/2Cl⁻ co-transporter, so much more salt and water leave in the urine.",
    page: "Slide 14",
    sub: "Pharmacology lecture 6 · Diuretics",
    file: "PHARM LECTURE 6",
    head: "Loop diuretics.",
    pre: "The most potent class.",
    hl: "They inhibit the Na⁺/K⁺/2Cl⁻ co-transporter in the thick ascending limb,",
    post: "producing a large natriuresis even when kidney function is reduced.",
  },
] as const;

function DemoCard() {
  const [tab, setTab] = useState(0);
  const d = DEMO[tab];
  return (
    <div className="gd-l-demo" id="workspace-preview">
      <div className="gd-l-demo-top">
        <span className="gd-l-mono">TRY IT · EXAMPLE MATERIAL</span>
        <div role="group" aria-label="Choose a subject" className="gd-l-tabs">
          {DEMO.map((t, i) => (
            <button key={t.label} type="button" aria-pressed={i === tab} onClick={() => setTab(i)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {/* key: a new subject replays the entrance and the highlight sweep. */}
      <div key={tab} className="gd-l-demo-body" aria-live="polite">
        <div className="gd-l-q gd-l-rise">{d.q}</div>
        <div className="gd-l-a gd-l-rise2">
          <p>{d.a}</p>
          <div className="gd-l-cite">
            <span className="gd-l-chip">{d.page}</span>
            <span>{d.sub}</span>
          </div>
          <div className="gd-l-paper">
            <div className="gd-l-paper-head">
              <span>{d.file}</span>
              <span>{d.page}</span>
            </div>
            <p>
              <strong>{d.head}</strong> {d.pre} <mark className="gd-l-hl">{d.hl}</mark> {d.post}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function Landing() {
  const { user } = useAuth();
  return (
    <div className="gd-home gd-l">
      <link rel="stylesheet" href={FONTS_HREF} />
      <a href="#main-content" className="gd-home-skip">
        Skip to content
      </a>
      <header className="gd-l-nav gd-l-wrap">
        <Link to="/" className="gd-l-logo" aria-label="G and D home">
          <BrandLogo size={30} />
        </Link>
        <nav className="gd-l-nav-links" aria-label="Main navigation">
          <a href="#how-it-works">How it works</a>
          <a href="#workspace-preview">The workspace</a>
        </nav>
        <NavAction />
      </header>

      <main id="main-content">
        <section className="gd-l-hero gd-l-wrap" aria-labelledby="hero-heading">
          <div className="gd-l-hero-copy">
            <p className="gd-l-mono gd-l-accent">MADE FOR BIG TEXTBOOKS</p>
            <h1 id="hero-heading">
              Less searching.
              <br />
              <span>More clarity.</span>
            </h1>
            <p className="gd-l-lead">
              Ask your textbook a question. G&amp;D answers from your own files and shows you the
              exact page, so you can check it in seconds.
            </p>
            <AuthCard />
            <p className="gd-l-small">Every answer carries its PDF page and book page.</p>
          </div>
          <DemoCard />
        </section>

        <section className="gd-l-bring gd-l-wrap" aria-label="What you can bring">
          <span className="gd-l-mono">BRING ANY OF THESE</span>
          <span>Textbooks up to {UPLOAD_LIMIT_LABEL} a file</span>
          <span>Lecture slides</span>
          <span>Notes and documents</span>
          <span>Photos of handouts</span>
        </section>

        <section className="gd-l-compare gd-l-wrap" aria-labelledby="compare-heading">
          <h2 id="compare-heading">Same textbook. A very different night before the exam.</h2>
          <div className="gd-l-compare-grid">
            <div>
              <p className="gd-l-mono">WITHOUT G&amp;D</p>
              <p>
                Flipping through 1,394 pages at 11pm, half sure the answer is in chapter 9, and
                screenshots from the group chat you can't trace back to anything.
              </p>
            </div>
            <div className="gd-l-compare-with">
              <p className="gd-l-mono gd-l-accent">WITH G&amp;D</p>
              <p>
                You ask once. You read the answer, then the page it came from. You close the book
                knowing exactly where it's written.
              </p>
            </div>
          </div>
        </section>

        <section id="how-it-works" className="gd-l-how gd-l-wrap" aria-labelledby="how-heading">
          <p className="gd-l-mono gd-l-accent">HOW IT WORKS</p>
          <h2 id="how-heading">From the book you have to the answer you can trust.</h2>
          <ol className="gd-l-steps">
            <li>
              <span className="gd-l-mono">01</span>
              <h3>Bring your books</h3>
              <p>
                Upload the textbooks, slides and notes you already study from. They're read once and
                kept in folders by course.
              </p>
            </li>
            <li>
              <span className="gd-l-mono">02</span>
              <h3>Ask in your own words</h3>
              <p>
                Answers are built from your files and tagged with the PDF page and the book page.
                Tap a page to see it highlighted.
              </p>
            </li>
            <li>
              <span className="gd-l-mono">03</span>
              <h3>Make it stick</h3>
              <p>
                Turn the same pages into a roadmap, practice questions or a Last Minute sheet the
                night before.
              </p>
            </li>
          </ol>
        </section>

        <section className="gd-l-page gd-l-wrap" aria-labelledby="page-heading">
          <h2 id="page-heading">
            Be the one who always knows <span>the page.</span>
          </h2>
          <ul>
            <li>Walk into the ward round knowing where it's written.</li>
            <li>Settle the group-chat argument with a page number.</li>
            <li>Revise from the source, not from someone's screenshot.</li>
          </ul>
        </section>

        <section className="gd-l-final gd-l-wrap" aria-labelledby="final-heading">
          <p className="gd-l-mono gd-l-accent">YOUR NEXT “I GET IT” STARTS HERE</p>
          <h2 id="final-heading">Make room for better understanding.</h2>
          <Link
            to={user ? "/app/chat" : "/auth"}
            search={user ? undefined : { mode: "signup" }}
            className="gd-home-button"
          >
            {user ? "Open your workspace" : "Start your workspace"}{" "}
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <p className="gd-l-small">
            Free to start. {FREE_QUESTIONS_PER_DAY} questions a day, reset at midnight UTC.
          </p>
        </section>
      </main>

      <footer className="gd-l-footer gd-l-wrap">
        <span>
          <strong>G&amp;D</strong> · A little clarity goes a long way.
        </span>
        <span className="gd-l-footer-right">
          <Link to="/privacy">Privacy Policy</Link>
          <span>© {new Date().getFullYear()} G&amp;D</span>
        </span>
      </footer>
    </div>
  );
}
