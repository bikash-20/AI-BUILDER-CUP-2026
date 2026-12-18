interface BrandMarkProps {
  size?: "sm" | "md";
  className?: string;
}

/**
 * The MU Strangers mark: two overlapping speech bubbles, the front one opaque
 * so the layering still reads at 16px. Same geometry as the generated icon set, so
 * the installed app and the header show one identity. The tile follows the accent
 * tokens; the bubbles are white, as in the icon.
 *
 * This replaced the Metropolitan University logo, which the app must not use.
 */
export function BrandMark({ size = "sm", className = "" }: BrandMarkProps) {
  const box =
    size === "md" ? "h-11 w-11 sm:h-14 sm:w-14" : "h-7 w-7 sm:h-8 sm:w-8";

  return (
    <svg
      viewBox="0 0 512 512"
      role="img"
      aria-label="MU Strangers"
      className={`shrink-0 ${box} ${className}`}
    >
      <defs>
        {/* style, not a stop-color attribute: var() is unreliable in SVG
            presentation attributes, and this is the one mark in the app. */}
        <linearGradient id="cs-brand" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: "var(--accent)" }} />
          <stop offset="1" style={{ stopColor: "var(--accent-to)" }} />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#cs-brand)" />
      <g opacity="0.55" fill="#fff">
        <rect x="200" y="96" width="200" height="176" rx="52" />
        <polygon points="316,268 368,268 362,320" />
      </g>
      <g fill="#fff">
        <rect x="112" y="196" width="200" height="176" rx="52" />
        <polygon points="156,368 208,368 160,420" />
      </g>
    </svg>
  );
}
