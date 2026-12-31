import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  actionableResearchRuns,
  canApproveResearchFinding,
  computeHoldOptions,
  formatGpuHours,
  isActiveResearchRun,
  researchBudgetRequest,
  toggleResearchOption,
  type ResearchBudgetRequest,
} from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  Finding,
  Gate,
  JobStatus,
  ResearchProjectId,
  ResearchSnapshot,
  Run,
} from "@t3tools/contracts/research";
import { formatUsd } from "@t3tools/shared/usageFormat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { researchRpc } from "./researchState";

type ResearchDecisionParams = {
  readonly environmentId: EnvironmentId;
  readonly researchProjectId: ResearchProjectId;
};

export function ResearchDecisionScreen({ route }: StaticScreenProps<ResearchDecisionParams>) {
  const { environmentId, researchProjectId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const state = useAtomValue(
    researchRpc.researchSnapshotAtomFamily({ environmentId, input: { researchProjectId } }),
  );
  const snapshot = AsyncResult.isSuccess(state) ? state.value : undefined;
  const canOperate = useAtomValue(researchRpc.answer.permissionAtom(environmentId));
  const connected = useRemoteEnvironmentRuntime(environmentId)?.connectionState === "connected";
  const findings =
    snapshot?.findings.filter(
      (finding) => finding.status === "critic-passed" || finding.status === "critic-broken",
    ) ?? [];
  const gates =
    snapshot?.gates.filter(
      (gate) => gate.status === "open" && (gate.kind !== "claims" || findings.length === 0),
    ) ?? [];
  const runs = snapshot ? actionableResearchRuns(snapshot.runs, snapshot.jobs) : [];
  const answer = useAtomCommand(researchRpc.answer.command, { reportFailure: false });
  const approve = useAtomCommand(researchRpc.approve.command, { reportFailure: false });
  const sendBack = useAtomCommand(researchRpc.sendBack.command, { reportFailure: false });
  const reject = useAtomCommand(researchRpc.reject.command, { reportFailure: false });
  const cancelJob = useAtomCommand(researchRpc.cancelJob.command, { reportFailure: false });
  const retryCollection = useAtomCommand(researchRpc.retryCollection.command, {
    reportFailure: false,
  });
  const canOperateRuns = useAtomValue(researchRpc.cancelJob.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"decision" | "run" | null>(null);
  const inFlight = useRef(false);
  const disabled = !canOperate || !connected || busy;

  async function submit(
    action: () => Promise<{ readonly _tag: "Success" | "Failure" }>,
    kind: "decision" | "run" = "decision",
  ) {
    if (!connected || inFlight.current) return false;
    if (kind === "run" ? !canOperateRuns : !canOperate) return false;
    inFlight.current = true;
    setBusy(true);
    setFailed(null);
    const result = await action();
    setFailed(result._tag === "Failure" ? kind : null);
    setBusy(false);
    inFlight.current = false;
    return result._tag === "Success";
  }

  return (
    <FitSheet
      avoidsKeyboard
      header={
        <SheetHeader
          title={gt`Research decisions`}
          {...(snapshot ? { subtitle: snapshot.project.title } : {})}
          onCancel={() => navigation.goBack()}
          dismissDisabled={busy}
        />
      }
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 20 }}
    >
      <View className="gap-4">
        {!snapshot ? (
          <Text className="text-foreground-muted">
            {state._tag === "Failure"
              ? gt`Couldn’t load research decisions.`
              : gt`Loading research decisions…`}
          </Text>
        ) : gates.length === 0 && findings.length === 0 ? (
          <Text className="text-foreground-muted">{gt`No pending research decisions.`}</Text>
        ) : null}
        {failed ? (
          <Text accessibilityRole="alert" className="text-danger-foreground">
            {failed === "run"
              ? gt`Couldn’t update the experiment run.`
              : gt`Couldn’t submit the research decision.`}
          </Text>
        ) : null}
        {!connected ? (
          <Text className="text-foreground-muted">
            {gt`Reconnect to the environment and try again.`}
          </Text>
        ) : snapshot && !canOperate ? (
          <Text className="text-foreground-muted">
            {gt`You don’t have permission to submit research decisions.`}
          </Text>
        ) : null}
        {findings.map((finding) => (
          <FindingReview
            key={`${environmentId}:${researchProjectId}:${finding.id}`}
            finding={finding}
            runs={snapshot?.runs ?? []}
            disabled={disabled}
            onApprove={(note) =>
              void submit(() =>
                approve({
                  environmentId,
                  input: { findingId: finding.id, ...(note ? { note } : {}) },
                }),
              )
            }
            onSendBack={(note) =>
              void submit(() =>
                sendBack({
                  environmentId,
                  input: { findingId: finding.id, ...(note ? { note } : {}) },
                }),
              )
            }
            onReject={(note) =>
              void submit(() =>
                reject({
                  environmentId,
                  input: { findingId: finding.id, ...(note ? { note } : {}) },
                }),
              )
            }
          />
        ))}
        {gates.map((gate) => (
          <GateDecision
            key={`${environmentId}:${researchProjectId}:${gate.id}`}
            gate={gate}
            snapshot={snapshot}
            disabled={disabled}
            onAnswer={(optionIds, note) =>
              submit(() =>
                answer({
                  environmentId,
                  input: { gateId: gate.id, optionIds, ...(note ? { note } : {}) },
                }),
              )
            }
          />
        ))}
        {runs.length > 0 ? (
          <Text accessibilityRole="header" className="text-sm font-semibold text-foreground">
            {gt`Experiment runs`}
          </Text>
        ) : null}
        {runs.map(({ run, job }) => (
          <RunStatus
            key={`${environmentId}:${researchProjectId}:${run.id}`}
            run={run}
            job={job}
            disabled={!canOperateRuns || !connected || busy}
            onCancel={() =>
              void submit(
                () => cancelJob({ environmentId, input: { researchProjectId, runId: run.id } }),
                "run",
              )
            }
            onRetryCollection={() =>
              void submit(
                () =>
                  retryCollection({ environmentId, input: { researchProjectId, runId: run.id } }),
                "run",
              )
            }
          />
        ))}
      </View>
    </FitSheet>
  );
}

function RunStatus(props: {
  readonly run: Run;
  readonly job: JobStatus | undefined;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onRetryCollection: () => void;
}) {
  const { run, job, disabled } = props;
  const gt = useGT();
  const active = isActiveResearchRun(run);
  const status = active
    ? run.status === "queued"
      ? gt({ context: "compute job state" })`Queued`
      : gt({ context: "compute job state" })`Running`
    : job?.collectionStatus === "failed"
      ? gt`This run’s evidence was not collected`
      : gt`Some of this run’s evidence is missing`;
  return (
    <View className="gap-3 rounded-2xl bg-grouped-card p-4">
      <View className="gap-1">
        <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
          {gt`Run ${{ number: run.number }}: ${{ change: run.change }}`}
        </Text>
        <Text className="text-sm text-foreground-muted">{status}</Text>
        {!active && job?.collectionError ? (
          <Text selectable className="text-sm text-foreground-muted">
            {job.collectionError}
          </Text>
        ) : null}
      </View>
      {active ? (
        <Button
          label={gt`Cancel run`}
          tone="danger"
          disabled={disabled}
          onPress={() =>
            void Dialog.confirm({
              title: gt`Cancel run ${{ number: run.number }}?`,
              message: gt`This stops the run’s job and records the run as cancelled. If no other run passes this step, the workflow may prune the branch.`,
              cancelText: gt`Let it run`,
              confirmText: gt`Cancel run`,
              destructive: true,
              onConfirm: props.onCancel,
            })
          }
        />
      ) : (
        <Button
          label={gt`Retry collection`}
          tone="secondary"
          disabled={disabled}
          onPress={props.onRetryCollection}
        />
      )}
    </View>
  );
}

function DecisionNote(props: {
  readonly note: string;
  readonly onChange: (note: string) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  return (
    <TextInput
      accessibilityLabel={gt`Decision note`}
      placeholder={gt`Add a note`}
      value={props.note}
      onChangeText={props.onChange}
      editable={!props.disabled}
      multiline
      className="min-h-12 rounded-xl bg-screen px-3 py-2 text-foreground"
    />
  );
}

function BudgetRow(props: { readonly label: string; readonly value: string }) {
  return (
    <View className="flex-row items-baseline justify-between gap-4 border-t border-border py-2">
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <Text selectable className="min-w-0 shrink text-right text-sm text-foreground">
        {props.value}
      </Text>
    </View>
  );
}

function BudgetRequest({ request }: { readonly request: ResearchBudgetRequest }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { branch, change, seed, gpuHours, maximumUsd, note } = request;
  return (
    <View className="gap-2">
      {change ? (
        <Text selectable className="text-foreground">
          {change}
        </Text>
      ) : null}
      {note ? (
        <Text selectable className="text-sm text-foreground-muted">
          {note}
        </Text>
      ) : null}
      <View>
        {branch ? (
          <BudgetRow label={gt`Branch`} value={`${branch.label} · ${branch.title}`} />
        ) : null}
        {seed !== undefined ? <BudgetRow label={gt`Seed`} value={String(seed)} /> : null}
        {gpuHours !== undefined ? (
          <BudgetRow label={gt`GPU-hours`} value={formatGpuHours(gpuHours)} />
        ) : null}
        {maximumUsd !== undefined ? (
          <BudgetRow label={gt`Maximum cost`} value={formatUsd(maximumUsd, locale)} />
        ) : null}
      </View>
    </View>
  );
}

function GateDecision(props: {
  readonly gate: Gate;
  readonly snapshot: ResearchSnapshot | undefined;
  readonly disabled: boolean;
  readonly onAnswer: (optionIds: readonly string[], note?: string) => Promise<boolean>;
}) {
  const { gate } = props;
  const gt = useGT();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [note, setNote] = useState("");
  const [answered, setAnswered] = useState(false);
  const disabled = props.disabled || answered;
  const selectionFull =
    gate.multiSelect &&
    gate.selectionLimit !== undefined &&
    selection.length >= gate.selectionLimit;
  const freeText = gate.kind === "question" && gate.options.length === 0;
  const reply = note.trim();
  const submitAnswer = async (optionIds: readonly string[]) => {
    if (!disabled && (await props.onAnswer(optionIds, reply || undefined))) setAnswered(true);
  };
  const budgetRequest = researchBudgetRequest(gate, props.snapshot);
  const hold = gate.kind === "budget" ? computeHoldOptions(gate) : undefined;
  return (
    <View className="gap-3 rounded-2xl bg-grouped-card p-4">
      <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
        {gate.title}
      </Text>
      {budgetRequest ? (
        <BudgetRequest request={budgetRequest} />
      ) : (
        <Text selectable className="text-sm text-foreground-muted">
          {gate.body}
        </Text>
      )}
      {hold?.approve && hold.cancel ? (
        <>
          <Button
            label={gt`Approve compute`}
            tone="primary"
            disabled={disabled}
            onPress={() => void submitAnswer(["proceed"])}
          />
          <Button
            label={gt`Cancel compute`}
            tone="secondary"
            disabled={disabled}
            onPress={() => void submitAnswer(["stop"])}
          />
        </>
      ) : (
        <>
          {gate.options.map((option) => {
            const checked = selection.includes(option.id);
            const optionDisabled = disabled || (!checked && selectionFull);
            return (
              <Pressable
                key={option.id}
                accessibilityRole={gate.multiSelect ? "checkbox" : "radio"}
                accessibilityState={{ checked, disabled: optionDisabled }}
                disabled={optionDisabled}
                onPress={() =>
                  setSelection((selected) => toggleResearchOption(selected, option.id, gate))
                }
                className={
                  checked
                    ? "rounded-xl bg-screen p-3"
                    : "rounded-xl border border-foreground-muted p-3"
                }
              >
                <Text className="text-foreground">
                  {checked ? "✓ " : ""}
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
          <DecisionNote note={note} onChange={setNote} disabled={disabled} />
          <Button
            label={gt`Submit decision`}
            tone="primary"
            disabled={disabled || (freeText ? !reply : selection.length === 0)}
            onPress={() => void submitAnswer(selection)}
          />
        </>
      )}
    </View>
  );
}

function FindingReview(props: {
  readonly finding: Finding;
  readonly runs: readonly Run[];
  readonly disabled: boolean;
  readonly onApprove: (note?: string) => void;
  readonly onSendBack: (note?: string) => void;
  readonly onReject: (note?: string) => void;
}) {
  const { finding, runs, disabled } = props;
  const gt = useGT();
  const [note, setNote] = useState("");
  const canApprove =
    finding.status === "critic-passed" && canApproveResearchFinding(finding.evidenceRunIds, runs);
  const evidence = runs.filter((run) => finding.evidenceRunIds.includes(run.id));
  return (
    <View className="gap-3 rounded-2xl bg-grouped-card p-4">
      <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
        {finding.label}
      </Text>
      <Text selectable className="text-foreground">
        {finding.claim}
      </Text>
      {finding.scope ? <Text className="text-foreground-muted">{finding.scope}</Text> : null}
      {evidence.map((run) => (
        <Text key={run.id} className="text-foreground-muted">
          {gt`Run ${{ number: run.number }}: ${{ change: run.change }}`}
        </Text>
      ))}
      {finding.critic.map((entry) => (
        <View key={entry.attack + entry.response}>
          <Text className="text-foreground">{entry.attack}</Text>
          <Text className="text-foreground-muted">{entry.response}</Text>
        </View>
      ))}
      {[...new Set(finding.caveats)].map((caveat) => (
        <Text key={caveat} className="text-foreground-muted">
          {caveat}
        </Text>
      ))}
      {!canApprove ? (
        <Text className="text-foreground-muted">{gt`Approval requires checked evidence.`}</Text>
      ) : null}
      <DecisionNote note={note} onChange={setNote} disabled={disabled} />
      <Button
        label={gt`Approve with note`}
        tone="primary"
        disabled={disabled || !canApprove || !note.trim()}
        onPress={() => props.onApprove(note.trim())}
      />
      <Button
        label={gt({ context: "research claim review action" })`Send back`}
        tone="secondary"
        disabled={disabled}
        onPress={() => props.onSendBack(note.trim() || undefined)}
      />
      <Button
        label={gt({ context: "research claim review action" })`Reject`}
        tone="danger"
        disabled={disabled}
        onPress={() => props.onReject(note.trim() || undefined)}
      />
    </View>
  );
}
