import { T } from "gt-react";
import { useId } from "react";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

export function DirectorControls({
  workers,
  disabled,
  onChange,
}: {
  readonly workers: number;
  readonly disabled: boolean;
  readonly onChange: (workers: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>
          <T>Swarm director</T>
        </Label>
        <Switch
          id={id}
          size="sm"
          checked={!!workers}
          disabled={disabled}
          onCheckedChange={(enabled) => onChange(enabled ? 2 : 0)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Your text model assigns work and shares results. The director can retry a failed job once
          and reuse unspent GPU-hours from finished branches. Approval gates still apply.
        </T>
      </p>
      {workers ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Label htmlFor={id + "-workers"}>
            <T>Parallel workers</T>
          </Label>
          <div className="w-36 shrink-0">
            <Select<number>
              value={workers}
              disabled={disabled}
              onValueChange={(value) => {
                if (value) onChange(value);
              }}
            >
              <SelectTrigger id={id + "-workers"} size="compact">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <SelectItem key={n} value={n}>
                    {n}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      ) : null}
    </div>
  );
}
