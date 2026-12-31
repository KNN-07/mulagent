import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

import { DraftField, type BackendForm } from "./BackendFormControls";
import type { SavedSshHost } from "./backendSetup.logic";

const FILTER_THRESHOLD = 8;

function savedHostAddress(host: SavedSshHost): string {
  const address = `${host.user ? `${host.user}@` : ""}${host.hostname ?? host.alias}`;
  return host.port === undefined ? address : `${address}:${host.port}`;
}

function SavedSshHostPicker({
  hosts,
  selectedAlias,
  machineLabel,
  onSelect,
}: {
  readonly hosts: ReadonlyArray<SavedSshHost>;
  readonly selectedAlias: string;
  readonly machineLabel: string;
  readonly onSelect: (host: SavedSshHost | null) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const visible = query
    ? hosts.filter((host) =>
        `${host.alias} ${savedHostAddress(host)}`.toLowerCase().includes(query),
      )
    : hosts;

  return (
    <div
      role="group"
      aria-labelledby="backend-saved-hosts-label"
      className="flex min-w-0 flex-col gap-1.5"
    >
      <span id="backend-saved-hosts-label" className="text-sm/4 font-medium">
        <T>Saved SSH hosts</T>
      </span>
      {hosts.length > FILTER_THRESHOLD ? (
        <Input
          type="search"
          size="sm"
          dir="ltr"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            // Enter would otherwise submit the setup form.
            if (event.key === "Enter") event.preventDefault();
          }}
          placeholder={gt`Filter hosts`}
          aria-label={gt`Filter hosts`}
        />
      ) : null}
      <div className="max-h-44 min-w-0 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border bg-background/60">
        {visible.map((host) => {
          const selected = host.alias === selectedAlias;
          return (
            <button
              key={host.alias}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(selected ? null : host)}
              className={cn(
                "flex w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-0.5 px-3 py-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected ? "bg-accent/50" : "hover:bg-accent/30",
              )}
            >
              <span dir="ltr" className="min-w-0 truncate font-mono font-medium text-foreground">
                {host.alias}
              </span>
              <span
                dir="ltr"
                className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground"
              >
                {savedHostAddress(host)}
              </span>
              {host.hasProxyJump ? (
                <Badge size="sm" variant="outline">
                  ProxyJump
                </Badge>
              ) : null}
            </button>
          );
        })}
        {visible.length === 0 ? (
          <p className="m-0 px-3 py-2 text-xs text-muted-foreground">
            <T>No hosts match this filter.</T>
          </p>
        ) : null}
      </div>
      <p className="m-0 text-2xs leading-relaxed text-muted-foreground">
        <T>
          Read from the SSH config on <Var>{machineLabel}</Var>, which also supplies the port, user,
          and jump host.
        </T>
      </p>
    </div>
  );
}

export function BackendSshFields({
  form,
  savedHosts,
  machineLabel,
  gatewayOpen,
  onGatewayOpenChange,
  onSelectSavedHost,
}: {
  readonly form: BackendForm;
  readonly savedHosts: ReadonlyArray<SavedSshHost>;
  readonly machineLabel: string;
  readonly gatewayOpen: boolean;
  readonly onGatewayOpenChange: (open: boolean) => void;
  readonly onSelectSavedHost: (host: SavedSshHost | null) => void;
}) {
  const { kind } = form.draft;
  const selectedAlias = form.draft.host.trim();
  const selectedHost = savedHosts.find((host) => host.alias === selectedAlias);
  const hostRequired = kind === "ssh";

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {savedHosts.length > 0 ? (
        <SavedSshHostPicker
          hosts={savedHosts}
          selectedAlias={selectedAlias}
          machineLabel={machineLabel}
          onSelect={onSelectSavedHost}
        />
      ) : null}

      <DraftField
        form={form}
        field="host"
        id="backend-host"
        label={hostRequired ? <T>SSH host</T> : <T>SSH host (optional)</T>}
        hint={
          hostRequired ? (
            <T>
              An alias from the SSH config on <Var>{machineLabel}</Var>, or user@host.
            </T>
          ) : kind === "ray" ? (
            <T>
              Leave blank to submit from <Var>{machineLabel}</Var>, or enter the Ray head node’s SSH
              alias.
            </T>
          ) : (
            <T>
              Leave blank to submit from <Var>{machineLabel}</Var>, or enter the login node.
            </T>
          )
        }
        placeholder={hostRequired ? "user@gpu-box.example.com" : "user@login.cluster.edu"}
      />

      <Collapsible open={gatewayOpen} onOpenChange={onGatewayOpenChange}>
        <CollapsibleTrigger render={<Button type="button" variant="ghost-muted" size="xs" />}>
          <ChevronDownIcon
            aria-hidden="true"
            className={cn("transition-transform", !gatewayOpen && "-rotate-90")}
          />
          <T>Gateway, port &amp; jump host</T>
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>
          <div className="mt-2 flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3.5">
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              <T>
                For a campus VPN gateway that maps one port to each server, or a bastion in front of
                the cluster. Leave a field blank to use the SSH config.
              </T>
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <DraftField
                form={form}
                field="sshPort"
                id="backend-ssh-port"
                label={<T>SSH port</T>}
                hint={<T>The gateway port that forwards to this server.</T>}
                placeholder={selectedHost?.port === undefined ? "2201" : String(selectedHost.port)}
              />
              <DraftField
                form={form}
                field="sshHostKeyAlias"
                id="backend-ssh-host-key-alias"
                label={<T>Host key alias</T>}
                hint={
                  <T>
                    The server’s own name or address, so servers behind one gateway keep separate
                    host keys.
                  </T>
                }
                placeholder="192.0.2.20"
              />
            </div>
            <DraftField
              form={form}
              field="sshJumpHost"
              id="backend-ssh-jump-host"
              label={<T>Jump host</T>}
              hint={<T>The bastion to connect through. Separate several with commas.</T>}
              placeholder="user@bastion.edu"
            />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
