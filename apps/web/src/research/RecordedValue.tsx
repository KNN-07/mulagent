import { part, plural, T, useGT } from "gt-react";

import { MessageCopyButton } from "~/components/chat/MessageCopyButton";

const MAX_INLINE_ITEMS = 6;
const MAX_INLINE_CHARS = 200;
const MAX_PREVIEW_CHARS = 1_000;

/** A recorded parameter. Runs log every sample ID, so a long value is a size until opened. */
export function RecordedValue({ value }: { readonly value: unknown }) {
  const gt = useGT();
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "-");
  const items = Array.isArray(value) ? value.length : 0;
  if (items <= MAX_INLINE_ITEMS && text.length <= MAX_INLINE_CHARS) {
    return (
      <code dir="ltr" className="font-mono wrap-anywhere">
        {text}
      </code>
    );
  }
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer text-muted-foreground tabular-nums hover:text-foreground">
        {items > MAX_INLINE_ITEMS
          ? gt`${plural({ count: items }, { one: part`${{ count: items }} item`, other: part`${{ count: items }} items` })}`
          : gt`${plural({ count: text.length }, { one: part`${{ count: text.length }} character`, other: part`${{ count: text.length }} characters` })}`}
      </summary>
      <code
        dir="ltr"
        className="mt-1 block max-h-32 overflow-y-auto rounded-md bg-code p-2 text-start font-mono text-2xs wrap-anywhere"
      >
        {text.slice(0, MAX_PREVIEW_CHARS)}
      </code>
      {text.length > MAX_PREVIEW_CHARS ? (
        <div className="mt-1 flex items-center justify-between gap-2 text-start text-2xs text-muted-foreground">
          <T>Only the start of this value is shown.</T>
          <MessageCopyButton text={text} label={gt`Copy contents`} size="icon-xs" variant="ghost" />
        </div>
      ) : null}
    </details>
  );
}
