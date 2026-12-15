import * as WebBrowser from "expo-web-browser";
import { supabase } from "./supabase";

// Custom URL scheme registered for the app (see app.json "scheme"). Supabase
// must list this exact value under Auth → URL Configuration → Redirect URLs.
export const NATIVE_AUTH_REDIRECT = "gandd://auth";

/**
 * Reads the access/refresh tokens out of the OAuth redirect URL fragment and
 * establishes the Supabase session. Returns true on success.
 */
async function completeSessionFromUrl(url: string): Promise<boolean> {
  const hashIndex = url.indexOf("#");
  if (hashIndex === -1) return false;

  const params = new URLSearchParams(url.slice(hashIndex + 1));
  const access_token = params.get("access_token");
  const refresh_token = params.get("refresh_token");
  if (!access_token || !refresh_token) return false;

  const { error } = await supabase.auth.setSession({ access_token, refresh_token });
  if (error) {
    console.error("[native-auth] setSession failed", error);
    return false;
  }
  return true;
}

/**
 * Starts Google sign-in. Opens the system auth browser (Google blocks OAuth in
 * embedded webviews) and finishes the Supabase session from the redirect back
 * to gandd://auth. Throws on failure so the caller can surface a message.
 */
export async function signInWithGoogleNative(): Promise<void> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: NATIVE_AUTH_REDIRECT,
      skipBrowserRedirect: true,
    },
  });
  if (error) throw error;
  if (!data?.url) throw new Error("Google sign-in could not start. Please try again.");

  const result = await WebBrowser.openAuthSessionAsync(data.url, NATIVE_AUTH_REDIRECT);
  if (result.type !== "success" || !result.url) {
    // User dismissed the browser, or it returned without a redirect URL.
    throw new Error("Google sign-in was cancelled.");
  }

  const ok = await completeSessionFromUrl(result.url);
  if (!ok) throw new Error("Could not complete Google sign-in. Please try again.");
}

/**
 * Sign in with Apple (iOS only). App Store guideline 4.8 requires it because
 * the app also offers Google sign-in. Uses the native Apple sheet, then hands
 * the identity token to Supabase. Supabase must have the Apple provider
 * enabled with "com.gandd.mobile" listed under Client IDs.
 */
export async function signInWithAppleNative(): Promise<void> {
  // Imported lazily so Android never loads the iOS-only module.
  const AppleAuthentication = await import("expo-apple-authentication");
  const Crypto = await import("expo-crypto");

  // Apple signs a SHA-256 of the nonce; Supabase checks it against the raw one.
  const rawNonce = Crypto.randomUUID();
  const hashedNonce = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    rawNonce,
  );

  let credential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "ERR_REQUEST_CANCELED") {
      throw new Error("Apple sign-in was cancelled.");
    }
    throw err;
  }
  if (!credential.identityToken) {
    throw new Error("Apple did not return a sign-in token. Please try again.");
  }

  const { error } = await supabase.auth.signInWithIdToken({
    provider: "apple",
    token: credential.identityToken,
    nonce: rawNonce,
  });
  if (error) throw error;

  // Apple sends the name only on the very first sign-in; keep it if we got it.
  const name = [credential.fullName?.givenName, credential.fullName?.familyName]
    .filter(Boolean)
    .join(" ");
  if (name) await supabase.auth.updateUser({ data: { full_name: name } });
}
