import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  canApproveResearchFinding,
  computeHoldOptions,
  toggleResearchOption,
} from "@t3tools/client-runtime/state/research";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Finding, Gate, ResearchProjectId, Run } from "@t3tools/contracts/research";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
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
  const answer = useAtomCommand(researchRpc.answer.command, { reportFailure: false });
  const approve = useAtomCommand(researchRpc.approve.command, { reportFailure: false });
  const sendBack = useAtomCommand(researchRpc.sendBack.command, { reportFailure: false });
  const reject = useAtomCommand(researchRpc.reject.command, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const disabled = !canOperate || !connected || busy;

  async function submit(action: () => Promise<{ readonly _tag: "Success" | "Failure" }>) {
    if (disabled || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    const result = await action();
    setFailed(result._tag === "Failure");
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
            {gt`Couldn’t submit the research decision.`}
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
      </View>
    </FitSheet>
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

function GateDecision(props: {
  readonly gate: Gate;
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
  const hold = gate.kind === "budget" ? computeHoldOptions(gate) : undefined;
  return (
    <View className="gap-3 rounded-2xl bg-grouped-card p-4">
      <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
        {gate.title}
      </Text>
      <Text selectable className="text-sm text-foreground-muted">
        {gate.body}
      </Text>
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
