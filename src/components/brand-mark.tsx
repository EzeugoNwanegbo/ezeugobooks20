// The G&D mark: "G&D" in Inter Extra Bold, kept as outlines so it looks the
// same everywhere (web, iOS, Android, icons) with no font to load. Generated
// from the font; 100 units tall.
export const MARK_W = 271.7;
export const MARK_D =
  "M46.6 99.8Q32.8 99.8 22.3 93.8Q11.8 87.7 5.9 76.6Q0 65.4 0 50.1Q0 34.2 6.2 23Q12.5 11.8 22.9 5.9Q33.4 0 46.4 0Q54.8 0 62 2.4Q69.2 4.8 74.9 9.3Q80.5 13.7 84 19.7Q87.5 25.8 88.4 33L65.1 33Q64.3 30 62.7 27.6Q61.1 25.2 58.7 23.6Q56.4 21.9 53.4 21.1Q50.4 20.2 46.8 20.2Q39.7 20.2 34.5 23.7Q29.2 27.1 26.4 33.8Q23.5 40.4 23.5 49.8Q23.5 59.2 26.3 65.9Q29.1 72.5 34.3 76.1Q39.5 79.6 46.8 79.6Q53.4 79.6 58 77.4Q62.5 75.3 64.8 71.3Q67.2 67.3 67.2 61.8L71.6 62.4L47.7 62.4L47.7 45.5L89.4 45.5L89.4 58.3Q89.4 71.3 84 80.6Q78.5 89.9 68.8 94.8Q59.1 99.8 46.6 99.8ZM129.9 100Q119.8 100 112.3 96.3Q104.9 92.6 100.9 86.5Q96.9 80.3 96.9 72.8Q96.9 67.1 99.1 62.7Q101.2 58.4 105.2 54.7Q109.2 51.1 114.5 47.6L134.7 34.7Q136.8 33.3 138.3 31.8Q139.7 30.2 140.4 28.5Q141.2 26.8 141.2 25.1Q141.2 22.2 139.1 20.2Q137 18.1 133.1 18.1Q130.5 18.1 128.6 19Q126.7 20 125.7 21.8Q124.7 23.6 124.7 26Q124.7 29 126.2 32.1Q127.8 35.2 130.6 38.6Q133.4 41.9 137 46.1L183.6 98.5L160.3 98.5L121.5 56.2Q118 52.3 114.3 47.7Q110.7 43.1 108.2 37.6Q105.7 32.2 105.7 25.7Q105.7 18.5 109.1 12.7Q112.5 6.8 118.6 3.4Q124.8 0 133 0Q141 0 146.7 3.2Q152.4 6.5 155.6 11.8Q158.7 17.2 158.7 23.7Q158.7 28.2 157.2 32.3Q155.6 36.3 152.7 39.8Q149.8 43.3 145.8 46.3L125.8 60.5Q122.7 62.9 120.8 65.4Q118.8 67.9 118.8 71.5Q118.8 74.7 120.4 77.1Q122 79.5 124.7 80.7Q127.5 82 131.2 82Q136.3 82 141.3 79.6Q146.2 77.2 150.3 72.9Q154.3 68.6 156.8 62.7Q159.3 56.8 159.3 49.7L177.8 49.7Q177.8 58.4 175.9 65.9Q174 73.3 170.3 79.1Q166.7 84.9 161.4 88.7L155.4 92.1Q149.8 96.2 143 98.1Q136.3 100 129.9 100ZM223.9 98.5L198 98.5L198 78.8L222.9 78.8Q231.2 78.8 237 76Q242.8 73.2 245.7 66.8Q248.7 60.4 248.7 49.9Q248.7 39.4 245.7 33Q242.7 26.7 236.9 23.8Q231.1 21 222.6 21L197.6 21L197.6 1.3L223.9 1.3Q238.7 1.3 249.4 7.1Q260.1 13 265.9 23.9Q271.7 34.8 271.7 49.9Q271.7 65 265.9 76Q260.1 86.9 249.4 92.7Q238.7 98.5 223.9 98.5ZM211.1 1.3L211.1 98.5L188.1 98.5L188.1 1.3Z";

/** The letters alone, in the current text colour. */
export function BrandGlyph({ height = 20, className }: { height?: number; className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${MARK_W} 100`}
      height={height}
      width={(height * MARK_W) / 100}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d={MARK_D} fill="currentColor" />
    </svg>
  );
}

/** The app mark: dark letters on a rounded copper tile. */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  const pad = MARK_W * 0.2;
  const side = MARK_W + pad * 2;
  return (
    <svg
      viewBox={`0 0 ${side} ${side}`}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width={side} height={side} rx={side * 0.27} fill="#A58763" />
      <path d={MARK_D} fill="#0E0B08" transform={`translate(${pad} ${(side - 100) / 2})`} />
    </svg>
  );
}

/** Mark + letters, for headers. */
export function BrandLogo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={`gd-brand-logo ${className ?? ""}`}>
      <BrandMark size={size} />
      <BrandGlyph height={size * 0.5} />
    </span>
  );
}
