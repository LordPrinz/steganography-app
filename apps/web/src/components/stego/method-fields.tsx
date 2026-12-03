"use client";

import type { MethodSelection, StegoMethod } from "@stego/contracts";
import { useId } from "react";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { NativeSelect } from "@/components/ui/native-select.tsx";
import { defaultSelection, METHOD_INFO, selectionError } from "@/lib/methods.ts";

type Ecc = MethodSelection["ecc"];

const ECC_OPTIONS = ["none", "hamming74", "repetition-3", "repetition-5", "repetition-7"] as const;
type EccOption = (typeof ECC_OPTIONS)[number];

const ECC_LABEL: Record<EccOption, string> = {
  none: "None",
  hamming74: "Hamming (7,4) — rate 4/7",
  "repetition-3": "Repetition ×3",
  "repetition-5": "Repetition ×5",
  "repetition-7": "Repetition ×7",
};

function eccOption(ecc: Ecc): EccOption {
  if (!ecc) return "none";
  if (ecc.code === "hamming74") return "hamming74";
  const option = `repetition-${ecc.factor}`;
  return (ECC_OPTIONS as readonly string[]).includes(option) ? (option as EccOption) : "none";
}

function eccFromOption(option: EccOption): Ecc {
  if (option === "none") return undefined;
  if (option === "hamming74") return { code: "hamming74" };
  return { code: "repetition", factor: Number(option.split("-")[1]) };
}

/** Number input value as a number; an empty field becomes NaN, which validation then reports. */
const num = (value: string) => (value.trim() === "" ? Number.NaN : Number(value));

/**
 * Parameters of one method (and optionally the method itself), plus the error-correcting code. The
 * value always keeps its method id; switching method resets the parameters to that method's defaults.
 */
export function MethodFields({
  value,
  onChange,
  methods,
  disabled,
}: {
  value: MethodSelection;
  onChange: (value: MethodSelection) => void;
  /** Methods offered in the picker; omit to hide the picker. */
  methods?: readonly StegoMethod[];
  disabled?: boolean;
}) {
  const id = useId();
  const error = selectionError(value);

  return (
    <div className="flex flex-col gap-3">
      {methods && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-method`}>Method</Label>
          <NativeSelect
            id={`${id}-method`}
            value={value.id}
            disabled={disabled}
            onChange={(e) => onChange(defaultSelection(e.target.value as StegoMethod))}
          >
            {methods.map((m) => (
              <option key={m} value={m}>
                {METHOD_INFO[m].label}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">{METHOD_INFO[value.id].description}</p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {value.id === "lsb" && (
          <Field id={`${id}-bpc`} label="Bits per channel" hint="1–8; more is louder">
            <Input
              id={`${id}-bpc`}
              type="number"
              min={1}
              max={8}
              step={1}
              disabled={disabled}
              value={Number.isNaN(value.params.bitsPerChannel) ? "" : value.params.bitsPerChannel}
              onChange={(e) =>
                onChange({ ...value, params: { bitsPerChannel: num(e.target.value) } })
              }
            />
          </Field>
        )}

        {value.id === "dct-koch-zhao" && (
          <>
            <Field id={`${id}-strength`} label="Strength" hint="Coefficient gap, (0, 1024]">
              <Input
                id={`${id}-strength`}
                type="number"
                min={1}
                max={1024}
                step="any"
                disabled={disabled}
                value={Number.isNaN(value.params.strength) ? "" : value.params.strength}
                onChange={(e) =>
                  onChange({ ...value, params: { ...value.params, strength: num(e.target.value) } })
                }
              />
            </Field>
            <Field id={`${id}-pair`} label="Coefficient pair" hint="Fixed per ADR 0007">
              <Input
                id={`${id}-pair`}
                readOnly
                disabled
                value={value.params.pair.map(([u, v]) => `(${u},${v})`).join(" ")}
              />
            </Field>
          </>
        )}

        {value.id === "dwt-qim" && (
          <>
            <Field id={`${id}-band`} label="Band">
              <NativeSelect
                id={`${id}-band`}
                disabled={disabled}
                value={value.params.band}
                onChange={(e) =>
                  onChange({
                    ...value,
                    params: { ...value.params, band: e.target.value as "LL" | "HL" | "LH" },
                  })
                }
              >
                <option value="LL">LL (approximation)</option>
                <option value="HL">HL (horizontal detail)</option>
                <option value="LH">LH (vertical detail)</option>
              </NativeSelect>
            </Field>
            <Field id={`${id}-level`} label="Level" hint="1–8; higher holds less">
              <Input
                id={`${id}-level`}
                type="number"
                min={1}
                max={8}
                step={1}
                disabled={disabled}
                value={Number.isNaN(value.params.level) ? "" : value.params.level}
                onChange={(e) =>
                  onChange({ ...value, params: { ...value.params, level: num(e.target.value) } })
                }
              />
            </Field>
            <Field id={`${id}-step`} label="Step" hint="Must exceed 2^(level+1)">
              <Input
                id={`${id}-step`}
                type="number"
                min={1}
                max={255}
                step="any"
                disabled={disabled}
                value={Number.isNaN(value.params.step) ? "" : value.params.step}
                onChange={(e) =>
                  onChange({ ...value, params: { ...value.params, step: num(e.target.value) } })
                }
              />
            </Field>
          </>
        )}

        <Field id={`${id}-ecc`} label="Error correction" hint="Trades capacity for robustness">
          <NativeSelect
            id={`${id}-ecc`}
            disabled={disabled}
            value={eccOption(value.ecc)}
            onChange={(e) => {
              const ecc = eccFromOption(e.target.value as EccOption);
              const { ecc: _drop, ...rest } = value;
              onChange((ecc ? { ...rest, ecc } : rest) as MethodSelection);
            }}
          >
            {ECC_OPTIONS.map((o) => (
              <option key={o} value={o}>
                {ECC_LABEL[o]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
