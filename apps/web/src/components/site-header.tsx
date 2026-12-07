"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { UserMenu } from "@/components/auth/user-menu.tsx";
import { LogoMark } from "@/components/brand/logo-mark.tsx";
import { ThemeToggle } from "@/components/theme-toggle.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet.tsx";
import { fileNumber, isActive, NAV_ITEMS } from "@/lib/nav.ts";
import { cn } from "@/lib/utils.ts";

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur supports-backdrop-filter:bg-background/60">
      {/* Classification strip: the case file's top margin. */}
      <div className="border-b border-signal/20 bg-signal/[0.06]">
        <p className="eyebrow mx-auto flex h-6 max-w-6xl items-center gap-3 overflow-hidden px-4 text-[0.625rem] whitespace-nowrap">
          <span className="text-signal">● Hidden in plain sight</span>
          <span aria-hidden="true">/</span>
          <span>LSB · DCT Koch–Zhao · DWT Haar + QIM</span>
          <span aria-hidden="true" className="hidden sm:inline">
            /
          </span>
          <span className="hidden sm:inline">Robustness lab</span>
        </p>
      </div>
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
              <Menu />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72">
            <SheetHeader>
              <SheetTitle className="flex items-center gap-2">
                <LogoMark className="size-5" />
                Steganography App
              </SheetTitle>
              <SheetDescription className="sr-only">Main navigation</SheetDescription>
            </SheetHeader>
            <nav aria-label="Main" className="flex flex-col gap-1 px-2">
              {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <Link
                    key={href}
                    href={href}
                    onClick={() => setOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-3 rounded-md border-l-2 px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted",
                      active
                        ? "border-signal bg-muted text-foreground"
                        : "border-transparent text-muted-foreground",
                    )}
                  >
                    <span className="font-mono text-xs text-signal">{fileNumber(href)}</span>
                    <Icon className="size-4" />
                    {label}
                  </Link>
                );
              })}
            </nav>
          </SheetContent>
        </Sheet>

        <Link
          href="/"
          className="group mr-4 flex items-center gap-2 truncate rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <LogoMark className="transition-transform duration-300 group-hover:rotate-90" />
          <span className="font-display text-xl leading-none tracking-tight">
            Stego<span className="text-signal italic">app</span>
          </span>
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV_ITEMS.map(({ href, label }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex items-baseline gap-1.5 rounded-md px-2.5 py-1.5 font-mono text-xs tracking-wider uppercase transition-colors hover:bg-muted hover:text-foreground",
                  "after:absolute after:inset-x-2.5 after:-bottom-[14px] after:h-0.5 after:bg-signal after:transition-transform after:duration-300",
                  active
                    ? "text-foreground after:scale-x-100"
                    : "text-muted-foreground after:scale-x-0",
                )}
              >
                <span className="text-[0.625rem] text-signal/80">{fileNumber(href)}</span>
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          <UserMenu />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
