import type { LucideIcon } from "lucide-react";
import { FlaskConical, History, Images, KeyRound, LockKeyhole, ScanSearch } from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
};

export const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/encode",
    label: "Encode",
    description: "Hide a message in an image with LSB, DCT or DWT.",
    icon: LockKeyhole,
  },
  {
    href: "/decode",
    label: "Decode",
    description: "Reveal a message hidden in a stego image.",
    icon: ScanSearch,
  },
  {
    href: "/lab",
    label: "Lab",
    description: "Measure how hidden data survives JPEG, resizing and blur.",
    icon: FlaskConical,
  },
  {
    href: "/gallery",
    label: "Gallery",
    description: "Your uploaded cover and stego images.",
    icon: Images,
  },
  {
    href: "/history",
    label: "History",
    description: "Past encode, decode and lab runs.",
    icon: History,
  },
  {
    href: "/key",
    label: "Key",
    description: "Create, rotate or revoke your secret stego key.",
    icon: KeyRound,
  },
];

export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Case-file number of a section ("01" for the first nav item), or undefined for pages outside the nav. */
export function fileNumber(href: string): string | undefined {
  const index = NAV_ITEMS.findIndex((item) => item.href === href);
  return index < 0 ? undefined : String(index + 1).padStart(2, "0");
}
