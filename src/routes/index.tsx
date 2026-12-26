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
      { title: "G&D — ask your textbook, see the exact page" },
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
  "https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@300;400;500;600&family=Source+Serif+4:wght@400;600&display=swap";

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
        <span>Use email instead</span>
      </Link>
      <p className="gd-home-auth-note">
        Free, {FREE_QUESTIONS_PER_DAY} questions a day. By continuing, you agree to our{" "}
        <Link to="/privacy">Privacy Policy</Link>.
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

// The real daily allowance (cookie_daily_base() in
// 20261222120000_cookies_20_a_day.sql); a question costs one.
const FREE_QUESTIONS_PER_DAY = 20;

// One example of an answer. The book is generic on purpose: it's an
// illustration, not a quote from a real edition.
function Example() {
  return (
    <figure className="gd-l-demo" aria-label="Example question and answer">
      <div className="gd-l-q">Why do ankles swell in heart failure?</div>
      <div className="gd-l-paper">
        <div className="gd-l-paper-head">
          <span>Your medicine textbook</span>
          <span>Page 434</span>
        </div>
        <p>
          <mark className="gd-l-hl">The kidneys hold on to salt and water,</mark> so fluid settles
          in the legs.
        </p>
      </div>
    </figure>
  );
}

// One screen, no scrolling, on a phone too (owner's call, 2026-12-26).
function Landing() {
  return (
    <div className="gd-home gd-l">
      <link rel="stylesheet" href={FONTS_HREF} />
      <header className="gd-l-nav gd-l-wrap">
        <Link to="/" className="gd-l-logo" aria-label="G and D home">
          <BrandLogo size={30} />
        </Link>
        <NavAction />
      </header>

      <main className="gd-l-hero gd-l-wrap">
        <div className="gd-l-copy">
          <h1>
            Stop searching your textbook. <span>Just ask it.</span>
          </h1>
          <p className="gd-l-lead">
            G&amp;D answers from your own books and shows you the exact page.
          </p>
        </div>
        <Example />
        <AuthCard />
      </main>
    </div>
  );
}
