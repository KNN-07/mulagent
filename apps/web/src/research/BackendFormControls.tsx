import { type ReactNode, type Ref } from "react";

import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";

import type { BackendFormDraft, BackendFormField } from "./backendSetup.logic";

export interface BackendForm {
  readonly draft: BackendFormDraft;
  readonly errors: Partial<Record<BackendFormField, string>>;
  readonly update: <K extends keyof BackendFormDraft>(field: K, value: BackendFormDraft[K]) => void;
}

type DraftTextField = {
  [K in BackendFormField]: BackendFormDraft[K] extends string ? K : never;
}[BackendFormField];

export function describedBy(...ids: ReadonlyArray<string | false | undefined>): string | undefined {
  const joined = ids.filter(Boolean).join(" ");
  return joined || undefined;
}

export function FormSection({
  headingId,
  title,
  children,
}: {
  readonly headingId: string;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <h3
        id={headingId}
        className="text-xs font-semibold tracking-wide uppercase text-muted-foreground"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="m-0 text-2xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="m-0 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SwitchField({
  id,
  label,
  description,
  error,
  checked,
  onCheckedChange,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly description: ReactNode;
  readonly error?: string | undefined;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const descriptionId = `${id}-description`;
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id}>{label}</Label>
        <p id={descriptionId} className="m-0 mt-0.5 text-xs leading-snug text-muted-foreground">
          {description}
        </p>
        {error ? (
          <p id={`${id}-error`} className="mt-1 text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </div>
      <div className="shrink-0 pt-0.5">
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(descriptionId, error && `${id}-error`)}
        />
      </div>
    </div>
  );
}

/** A labelled input bound to one text field of the backend draft. */
export function DraftField({
  form,
  field,
  id,
  label,
  hint,
  placeholder,
  number,
  prose = false,
  inputRef,
}: {
  readonly form: BackendForm;
  readonly field: DraftTextField;
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly placeholder?: string | undefined;
  readonly number?: { readonly min: number; readonly step: number | "any" };
  /** Human-readable text follows its own direction; everything else is code and stays left to right. */
  readonly prose?: boolean;
  readonly inputRef?: Ref<HTMLInputElement>;
}) {
  const error = form.errors[field];
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <Input
        ref={inputRef}
        id={id}
        font={prose ? "default" : "mono"}
        value={form.draft[field]}
        onChange={(event) => form.update(field, event.target.value)}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(hint ? `${id}-hint` : undefined, error && `${id}-error`)}
        {...(number ? { type: "number", min: number.min, step: number.step } : {})}
      />
    </Field>
  );
}
