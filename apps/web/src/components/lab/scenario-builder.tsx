"use client";

import type { AttackType } from "@stego/contracts";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { NativeSelect } from "@/components/ui/native-select.tsx";
import {
  ATTACK_INFO,
  ATTACK_TYPES,
  type BuiltScenarios,
  type ChainDraft,
  defaultDraft,
  describeScenario,
  emptyDraft,
  MAX_CHAIN_STEPS,
  newChain,
  newStep,
  type ScenarioDraft,
  type StepDraft,
} from "@/lib/lab-scenarios.ts";

/** Which attacks to run: a list per attack type, plus chains that apply several in order. */
export function ScenarioBuilder({
  value,
  built,
  onChange,
  disabled,
}: {
  value: ScenarioDraft;
  built: BuiltScenarios;
  onChange: (draft: ScenarioDraft) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const patch = (p: Partial<ScenarioDraft>) => onChange({ ...value, ...p });
  const patchChain = (key: number, fn: (c: ChainDraft) => ChainDraft | null) =>
    patch({
      chains: value.chains.flatMap((c) => (c.key === key ? (fn(c) ?? []) : [c])),
    });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={value.baseline}
            disabled={disabled}
            onChange={(e) => patch({ baseline: e.target.checked })}
          />
          Include the baseline (no attack)
        </label>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange(defaultDraft())}
          >
            Use the standard set
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => onChange(emptyDraft())}
          >
            Clear
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {ATTACK_TYPES.map((type) => (
          <div key={type} className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-${type}`}>
              {ATTACK_INFO[type].name} {ATTACK_INFO[type].field}s
            </Label>
            <Input
              id={`${id}-${type}`}
              value={value[type]}
              disabled={disabled}
              inputMode="decimal"
              autoComplete="off"
              placeholder={ATTACK_INFO[type].placeholder}
              onChange={(e) => patch({ [type]: e.target.value })}
              className="tabular-nums"
            />
            <p className="text-xs text-muted-foreground">{ATTACK_INFO[type].hint}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium">Chains</h3>
            <p className="text-xs text-muted-foreground">
              Several attacks one after another, top to bottom, like an image that is resized and
              then re-saved.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => patch({ chains: [...value.chains, newChain()] })}
          >
            <Plus />
            Add chain
          </Button>
        </div>

        {value.chains.map((chain, c) => (
          <fieldset key={chain.key} className="flex flex-col gap-2 rounded-lg border p-3">
            <legend className="flex items-center gap-1 px-1 text-sm font-medium">
              Chain {c + 1}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={`Remove chain ${c + 1}`}
                onClick={() => patchChain(chain.key, () => null)}
              >
                <Trash2 />
              </Button>
            </legend>
            {chain.steps.map((step, s) => (
              <StepRow
                key={step.key}
                chain={c + 1}
                index={s}
                step={step}
                count={chain.steps.length}
                disabled={disabled}
                onChange={(next) =>
                  patchChain(chain.key, (ch) => ({
                    ...ch,
                    steps: ch.steps.map((x) => (x.key === step.key ? next : x)),
                  }))
                }
                onMove={(by) =>
                  patchChain(chain.key, (ch) => {
                    const steps = [...ch.steps];
                    const [moved] = steps.splice(s, 1);
                    if (moved) steps.splice(s + by, 0, moved);
                    return { ...ch, steps };
                  })
                }
                onRemove={() =>
                  patchChain(chain.key, (ch) => ({
                    ...ch,
                    steps: ch.steps.filter((x) => x.key !== step.key),
                  }))
                }
              />
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-start"
              disabled={disabled || chain.steps.length >= MAX_CHAIN_STEPS}
              onClick={() =>
                patchChain(chain.key, (ch) => ({ ...ch, steps: [...ch.steps, newStep()] }))
              }
            >
              <Plus />
              Add step
            </Button>
          </fieldset>
        ))}
      </div>

      <div className="flex flex-col gap-2" aria-live="polite">
        <p className="text-sm font-medium">
          {built.scenarios.length} scenario{built.scenarios.length === 1 ? "" : "s"} will run
        </p>
        {built.scenarios.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {built.scenarios.map((s) => {
              const label = describeScenario(s);
              return (
                <li key={label}>
                  <Badge variant="secondary">{label}</Badge>
                </li>
              );
            })}
          </ul>
        )}
        {built.errors.length > 0 && (
          <Alert variant="destructive" role="alert">
            <ul className="list-inside list-disc">
              {built.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </Alert>
        )}
      </div>
    </div>
  );
}

function StepRow({
  chain,
  index,
  step,
  count,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  chain: number;
  index: number;
  step: StepDraft;
  count: number;
  disabled?: boolean;
  onChange: (step: StepDraft) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const name = `chain ${chain}, step ${index + 1}`;
  return (
    <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 sm:grid-cols-[10rem_1fr_auto]">
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-type`} className="text-xs text-muted-foreground">
          Step {index + 1}
        </Label>
        <NativeSelect
          id={`${id}-type`}
          value={step.type}
          disabled={disabled}
          onChange={(e) => onChange({ ...step, type: e.target.value as AttackType })}
        >
          {ATTACK_TYPES.map((t) => (
            <option key={t} value={t}>
              {ATTACK_INFO[t].name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-value`} className="text-xs text-muted-foreground">
          {ATTACK_INFO[step.type].field}
        </Label>
        <Input
          id={`${id}-value`}
          value={step.value}
          disabled={disabled}
          inputMode="decimal"
          autoComplete="off"
          className="tabular-nums"
          onChange={(e) => onChange({ ...step, value: e.target.value })}
        />
      </div>
      <div className="flex h-8 items-center">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || index === 0}
          onClick={() => onMove(-1)}
          aria-label={`Move ${name} up`}
        >
          <ArrowUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || index === count - 1}
          onClick={() => onMove(1)}
          aria-label={`Move ${name} down`}
        >
          <ArrowDown />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || count === 1}
          onClick={onRemove}
          aria-label={`Remove ${name}`}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}
