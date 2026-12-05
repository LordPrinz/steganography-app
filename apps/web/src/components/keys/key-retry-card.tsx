"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { KeyField } from "@/components/keys/key-field.tsx";
import { useStegoKey } from "@/components/keys/key-provider.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card.tsx";
import { formatCountdown, useCooldown } from "@/hooks/use-cooldown.ts";
import { ApiRequestError } from "@/lib/api.ts";
import { verifyKey } from "@/lib/key-api.ts";
import { keyRefusalMessage, keyRequestErrorMessage } from "@/lib/key-errors.ts";
import { MALFORMED_KEY_MESSAGE, parseKeyInput } from "@/lib/stego-key.ts";

/** The text for a failed key check: under the field when the key itself was refused, else in the alert. */
interface Problem {
  field: string | null;
  form: string | null;
}

function describe(error: unknown): Problem {
  const field = keyRefusalMessage(error);
  return field ? { field, form: null } : { field: null, form: keyRequestErrorMessage(error) };
}

/**
 * Shown after a sign-in that worked but whose key did not check out. The user is signed in already, so
 * they can fix the key, or go on without one.
 */
export function KeyRetryCard({
  initialError,
  initialValue,
  returnTo,
}: {
  initialError: unknown;
  initialValue: string;
  returnTo: string;
}) {
  const router = useRouter();
  const { setKey } = useStegoKey();
  const cooldown = useCooldown();
  const [value, setValue] = useState(initialValue);
  const [problem, setProblem] = useState<Problem>(() => describe(initialError));
  const [checking, setChecking] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (checking || done || cooldown.secondsLeft > 0) return;
    const input = parseKeyInput(value);
    if (input.status !== "valid") {
      setProblem({
        field:
          input.status === "empty"
            ? "Enter your key, or continue without one."
            : MALFORMED_KEY_MESSAGE,
        form: null,
      });
      return;
    }
    setChecking(true);
    const check = await verifyKey(input.key);
    setChecking(false);
    if (check.ok) {
      setKey(input.key);
      setDone(true);
      router.replace(returnTo);
      return;
    }
    if (check.error instanceof ApiRequestError && check.error.status === 429) {
      cooldown.start(check.error.retryAfterSeconds ?? 30);
    }
    setProblem(describe(check.error));
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <h1 className="font-heading text-lg leading-snug font-medium">Check your key</h1>
        <CardDescription>
          You are signed in, but the key was not accepted. Fix it here, or continue and add a key
          later.
        </CardDescription>
      </CardHeader>
      <form onSubmit={onSubmit} noValidate aria-busy={checking}>
        <CardContent className="flex flex-col gap-4">
          {problem.form && (
            <Alert variant="destructive" role="alert">
              {problem.form}
            </Alert>
          )}
          {done && <Alert role="status">Key verified. Redirecting…</Alert>}
          <KeyField
            value={value}
            onChange={(next) => {
              setValue(next);
              setProblem({ field: null, form: problem.form });
            }}
            error={problem.field}
            readOnly={checking || done}
            autoFocus
          />
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button
              type="submit"
              size="lg"
              aria-disabled={checking || done || cooldown.secondsLeft > 0}
              aria-busy={checking}
              className="aria-disabled:opacity-50 sm:flex-1"
            >
              {checking && <Loader2 className="animate-spin" />}
              {cooldown.secondsLeft > 0
                ? `Try again in ${formatCountdown(cooldown.secondsLeft)}`
                : checking
                  ? "Checking…"
                  : "Check key"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={done}
              className="sm:flex-1"
              onClick={() => router.replace(returnTo)}
            >
              Continue without a key
            </Button>
          </div>
        </CardContent>
      </form>
    </Card>
  );
}
