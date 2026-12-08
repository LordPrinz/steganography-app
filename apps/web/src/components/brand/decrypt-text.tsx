"use client";

import { useEffect, useState } from "react";

const GLYPHS = "01░▒▓█<>/\\#$%&*+=?";

/**
 * Text that resolves out of noise, left to right, once on mount. The server renders the plain text, so it reads
 * the same without JavaScript, to screen readers (the animated copy is hidden from them) and with reduced motion.
 */
export function DecryptText({
  text,
  durationMs = 1100,
  className,
}: {
  text: string;
  durationMs?: number;
  className?: string;
}) {
  const [shown, setShown] = useState(text);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const settled = Math.floor(progress * text.length);
      let next = text.slice(0, settled);
      for (let i = settled; i < text.length; i++) {
        next += text[i] === " " ? " " : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      }
      setShown(next);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, durationMs]);

  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">{shown}</span>
    </span>
  );
}
