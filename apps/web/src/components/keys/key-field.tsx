"use client";

import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

interface KeyFieldProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  label?: string;
  /** Text under the field, shown while there is no error. */
  hint?: ReactNode;
  error?: string | null;
  disabled?: boolean;
  /** Read-only instead of disabled: the field stays focusable while a request runs. */
  readOnly?: boolean;
  autoFocus?: boolean;
  name?: string;
  /** Marks the label "(optional)". Default true. */
  optional?: boolean;
}

/**
 * A key input that is safe to paste into: masked by default with a show/hide toggle, no spell check,
 * capitalisation or autofill, and `sk_` keys can be pasted with surrounding whitespace.
 */
export function KeyField({
  value,
  onChange,
  onBlur,
  label = "Stego key",
  hint,
  error,
  disabled,
  readOnly,
  autoFocus,
  name = "stego-key",
  optional = true,
}: KeyFieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {label}
        {optional && <span className="font-normal text-muted-foreground">(optional)</span>}
      </Label>
      <div className="relative">
        <Input
          id={id}
          name={name}
          type={shown ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          placeholder="sk_…"
          // A key is not a password: stop browsers and password managers from offering to save or fill it.
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          data-form-type="other"
          enterKeyHint="go"
          autoFocus={autoFocus}
          disabled={disabled}
          readOnly={readOnly}
          aria-disabled={disabled || readOnly}
          aria-invalid={Boolean(error)}
          aria-describedby={
            [hint && !error && hintId, error && errorId].filter(Boolean).join(" ") || undefined
          }
          className="pr-10 font-mono text-sm tracking-tight"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-1 right-1"
          aria-label={shown ? "Hide key" : "Show key"}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {hint && !error && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
