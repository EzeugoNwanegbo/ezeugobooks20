// Phone numbers for WhatsApp study updates (onboarding, 2026-12-16).
// Stored in international form, "+2348012345678" - the same rule as the
// user_profiles_phone_format check in the database.

export const COUNTRY_CODES: { code: string; label: string }[] = [
  { code: "234", label: "🇳🇬 +234" },
  { code: "233", label: "🇬🇭 +233" },
  { code: "254", label: "🇰🇪 +254" },
  { code: "27", label: "🇿🇦 +27" },
  { code: "256", label: "🇺🇬 +256" },
  { code: "255", label: "🇹🇿 +255" },
  { code: "237", label: "🇨🇲 +237" },
  { code: "44", label: "🇬🇧 +44" },
  { code: "1", label: "🇺🇸 +1" },
  { code: "91", label: "🇮🇳 +91" },
];

/**
 * "0803 123 4567" with code 234 -> "+2348031234567". A number typed with its
 * own "+" keeps that country code instead. Null when it can't be a phone number.
 */
export function normalizePhone(countryCode: string, typed: string): string | null {
  const raw = typed.trim();
  let digits: string;
  if (raw.startsWith("+") || raw.startsWith("00")) {
    digits = raw.replace(/^00/, "").replace(/\D/g, "");
  } else {
    const local = raw.replace(/\D/g, "").replace(/^0+/, "");
    if (!local) return null;
    digits = `${countryCode}${local}`;
  }
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
}
