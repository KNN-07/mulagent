import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/** Cut off by CSS only, so selecting it copies the whole hash. */
export function HashValue({ value }: { readonly value: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <code dir="ltr" className="block min-w-0 truncate font-mono select-all">
            {value}
          </code>
        }
      />
      <TooltipPopup variant="path">{value}</TooltipPopup>
    </Tooltip>
  );
}
