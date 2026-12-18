import type { Metadata, Viewport } from "next";
import {
  Bricolage_Grotesque,
  JetBrains_Mono,
} from "next/font/google";
import {
  ACCENT_STORAGE_KEY,
  DEFAULT_ACCENT,
} from "@/lib/accent";
import { DEFAULT_THEME, THEME_STORAGE_KEY } from "@/lib/theme";
import "./globals.css";

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-display",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "MU Strangers — Anonymous Campus Chat",
  description:
    "Random 1-on-1 anonymous text chat for Metropolitan University students. Ephemeral sessions with zero message storage.",
  applicationName: "MU Strangers",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "MU Strangers",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#eef3fb",
};

/*
 * Runs before first paint so a saved theme never flashes the default on reload.
 * Deliberately not `useServerInsertedHTML`: this is a static export, so there is
 * no per-request HTML to insert into — the script ships inside the one document
 * that was built at deploy time.
 */
const THEME_INIT_SCRIPT = `
try {
  var stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
  var theme = stored === "light" || stored === "dark" ? stored : ${JSON.stringify(DEFAULT_THEME)};
  document.documentElement.dataset.theme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "light" ? "#eef3fb" : "#0b1220");
} catch (e) {
  document.documentElement.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
}
`;

const ACCENT_INIT_SCRIPT = `
try {
  var storedAccent = localStorage.getItem(${JSON.stringify(ACCENT_STORAGE_KEY)});
  var accent = storedAccent === "blue" || storedAccent === "chocolate" || storedAccent === "pink"
    ? storedAccent
    : ${JSON.stringify(DEFAULT_ACCENT)};
  document.documentElement.dataset.accent = accent;
} catch (e) {
  document.documentElement.dataset.accent = ${JSON.stringify(DEFAULT_ACCENT)};
}
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The inline script below writes data-theme before React hydrates, so the
    // server markup and the live DOM deliberately disagree. suppressHydrationWarning
    // tells React to leave that one attribute alone; the script is the sole writer.
    <html
      lang="en"
      suppressHydrationWarning
      className={`${bricolage.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: ACCENT_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">
        {children}
      </body>
    </html>
  );
}
