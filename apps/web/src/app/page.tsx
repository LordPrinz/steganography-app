import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { BitPlane } from "@/components/brand/bit-plane.tsx";
import { DecryptText } from "@/components/brand/decrypt-text.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { NAV_ITEMS } from "@/lib/nav.ts";

/** The three techniques, as dossier entries: where each one puts the bits. */
const METHODS = [
  {
    code: "M-1",
    name: "LSB",
    domain: "Spatial",
    where: "The low bits of R, G and B, visited in an order only your key can retrace.",
  },
  {
    code: "M-2",
    name: "DCT · Koch–Zhao",
    domain: "Frequency",
    where:
      "Which of two coefficients is larger in each 8×8 luminance block — the space JPEG works in.",
  },
  {
    code: "M-3",
    name: "DWT Haar + QIM",
    domain: "Wavelet",
    where:
      "Coefficients of one Haar wavelet band, nudged onto one of two lattices to spell each bit.",
  },
] as const;

export default function HomePage() {
  return (
    <div className="flex flex-col gap-16 sm:gap-20">
      <Hero />
      <Methods />
      <CaseFiles />
    </div>
  );
}

function Hero() {
  return (
    <section className="grid items-center gap-10 lg:grid-cols-[1.15fr_1fr]">
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-4">
          <p className="eyebrow">Case file · Steganography</p>
          <span className="stamp">Classified</span>
        </div>
        <h1 className="font-display text-5xl leading-[0.95] tracking-tight sm:text-7xl">
          <DecryptText text="Hide a message" />
          <br />
          <span className="text-signal italic">
            <DecryptText text="in plain sight." durationMs={1500} />
          </span>
        </h1>
        <p className="group max-w-xl text-lg text-muted-foreground">
          Every photo carries noise nobody looks at. This app writes{" "}
          <span className="redact">your secret</span> into that noise with LSB, DCT or DWT — then a
          lab measures whether it <span className="redact">survives</span> JPEG compression,
          resizing and blur.
          <span className="eyebrow redact-hint mt-2 text-[0.625rem]">Hover to declassify</span>
        </p>
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg" className="h-10 px-4">
            <Link href="/encode">
              Hide a message
              <ArrowRight data-icon="inline-end" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline" className="h-10 px-4">
            <Link href="/decode">Reveal one</Link>
          </Button>
        </div>
      </div>
      <Specimen />
    </section>
  );
}

/** The "evidence photo": bit plane 0 of a cover image with one pixel's bytes read out. */
function Specimen() {
  return (
    <figure className="scanlines rotate-1 rounded-md border bg-card p-5 shadow-[0_1px_0_var(--border),0_20px_50px_-20px_oklch(0_0_0/35%)] transition-transform duration-500 hover:rotate-0">
      <div className="mb-4 flex items-center justify-between">
        <span className="eyebrow">Exhibit A · bit plane 0</span>
        <span className="eyebrow text-signal">● rec</span>
      </div>
      <BitPlane rows={9} />
      <figcaption className="mt-5 grid gap-1 font-mono text-xs sm:text-sm">
        <ByteRow channel="R" high="1011 011" low="1" />
        <ByteRow channel="G" high="0110 100" low="0" />
        <ByteRow channel="B" high="1100 101" low="1" />
        <p className="mt-3 font-sans text-xs text-muted-foreground">
          Flipping the <span className="text-signal">last bit</span> changes a channel by 1 of 255 —
          invisible to the eye.
        </p>
      </figcaption>
    </figure>
  );
}

function ByteRow({ channel, high, low }: { channel: string; high: string; low: string }) {
  return (
    <p className="flex items-center gap-3">
      <span className="w-4 text-muted-foreground">{channel}</span>
      <span className="tracking-widest">
        {high}
        <span className="lsb-bit font-bold">{low}</span>
      </span>
    </p>
  );
}

function Methods() {
  return (
    <section className="flex flex-col gap-6" aria-labelledby="methods-title">
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Section 2 · Methods</p>
          <h2 id="methods-title" className="font-display text-3xl tracking-tight sm:text-4xl">
            Three places to hide a bit
          </h2>
        </div>
        <Link
          href="/lab"
          className="eyebrow hidden items-center gap-1 text-foreground hover:text-signal sm:flex"
        >
          Compare them in the lab <ArrowUpRight className="size-3.5" />
        </Link>
      </div>
      <ol className="grid gap-px overflow-hidden rounded-md border bg-border md:grid-cols-3">
        {METHODS.map((m) => (
          <li key={m.code} className="flex flex-col gap-3 bg-card p-5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-signal">{m.code}</span>
              <span className="eyebrow rounded-sm border px-1.5 py-0.5 text-[0.625rem]">
                {m.domain}
              </span>
            </div>
            <h3 className="text-lg font-semibold tracking-tight">{m.name}</h3>
            <p className="text-sm text-muted-foreground">{m.where}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function CaseFiles() {
  return (
    <section className="flex flex-col gap-6" aria-labelledby="files-title">
      <div>
        <p className="eyebrow">Section 3 · Index</p>
        <h2 id="files-title" className="font-display text-3xl tracking-tight sm:text-4xl">
          Open a file
        </h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {NAV_ITEMS.map(({ href, label, description, icon: Icon }, i) => (
          <Link
            key={href}
            href={href}
            className="group rounded-md focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Card className="h-full transition-all duration-300 group-hover:-translate-y-0.5 group-hover:bg-muted/40">
              <CardHeader className="gap-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-muted-foreground">
                    FILE <span className="text-signal">{String(i + 1).padStart(2, "0")}</span>
                  </span>
                  <Icon className="size-4 text-muted-foreground transition-colors group-hover:text-signal" />
                </div>
                <CardTitle className="flex items-center gap-2 text-lg">
                  {label}
                  <ArrowRight className="ml-auto size-4 -translate-x-1 opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
                </CardTitle>
                <CardDescription>{description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </div>
    </section>
  );
}
