import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site-footer.tsx";
import { SiteHeader } from "@/components/site-header.tsx";
import { cn } from "@/lib/utils.ts";
import { Providers } from "./providers.tsx";
import "./globals.css";

const geist = Geist({ subsets: ["latin", "latin-ext"], variable: "--font-sans" });
const geistMono = Geist_Mono({ subsets: ["latin", "latin-ext"], variable: "--font-mono-face" });
// Display face for page titles: the headline of a case file.
const instrumentSerif = Instrument_Serif({
  subsets: ["latin", "latin-ext"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-display-face",
});

export const metadata: Metadata = {
  title: { default: "Steganography App", template: "%s · Steganography App" },
  description: "Hide data in images and test how well it survives JPEG, resizing and blur.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

// Reading the request headers makes every page render per request, which is what lets Next put the nonce of
// `proxy.ts` on its scripts and styles.
export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    // next-themes sets the theme class on <html> before hydration.
    <html
      lang="pl"
      className={cn("font-sans", geist.variable, geistMono.variable, instrumentSerif.variable)}
      suppressHydrationWarning
    >
      <body className="flex min-h-dvh flex-col antialiased">
        <Providers nonce={nonce}>
          <SiteHeader />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:py-12">{children}</main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
