"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Two-step delete state that moves focus to the button the toggle reveals: the confirm
 * button when confirming starts, the opening button when it is cancelled.
 */
export function useConfirmFocus() {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each toggle only.
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (confirming ? confirmRef : triggerRef).current?.focus();
  }, [confirming]);

  function toggle(next: boolean) {
    moveFocus.current = true;
    setConfirming(next);
  }

  return { confirming, toggle, confirmRef, triggerRef };
}
