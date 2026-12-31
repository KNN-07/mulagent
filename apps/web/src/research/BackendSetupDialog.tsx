import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BackendConfig,
  BackendId,
  BackendSetup,
  BackendTestResult,
} from "@t3tools/contracts/research";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogAction, DialogClose } from "~/components/ui/dialog";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Separator } from "~/components/ui/separator";
import {
  WizardFooter,
  WizardHeader,
  WizardPanel,
  WizardPopup,
  WizardSteps,
} from "~/components/ui/wizard";

import { BackendAdvancedFields } from "./BackendAdvancedFields";
import { BackendEssentialFields } from "./BackendEssentialFields";
import { Field, type BackendForm } from "./BackendFormControls";
import { BackendReviewSummary } from "./BackendReviewSummary";
import { BackendTestPanel } from "./BackendTestPanel";
import { BackendTypeStep } from "./BackendTypeStep";
import {
  applyCloudGpuSelection,
  applyLocalProbe,
  BACKEND_CARD_LABELS,
  BACKEND_CARD_TYPES,
  backendCardForKind,
  claimProbedField,
  clearLocalProbe,
  createDefaultBackendDraft,
  draftFromBackendConfig,
  fillFromLocalProbe,
  hasAdvancedConfigValues,
  isAdvancedField,
  isGatewayField,
  kindForBackendCard,
  placeBackendErrors,
  queueSchedulerForKind,
  selectSavedSshHost,
  suggestBackendId,
  switchCloudProvider,
  switchDraftKind,
  updateDraftField,
  validateAndBuildBackendConfig,
  type BackendCardType,
  type BackendFormDraft,
  type BackendFormField,
  type ProbeOwnership,
  type QueueScheduler,
} from "./backendSetup.logic";
import { errorMessage, getResearchClient, reportMutationError } from "./researchStore";
import { useCanManageBackends } from "./rpcClient";
import { useLoaded } from "./useLoaded";

const TYPE_STEP = 0;
const CONFIGURE_STEP = 1;
const VERIFY_STEP = 2;

/** The control a keyboard user continues from when a step opens. */
const STEP_FOCUS: Record<number, string> = {
  [TYPE_STEP]: '[role="radio"][aria-checked="true"]',
  [CONFIGURE_STEP]: '[data-slot="toggle"][data-pressed], #backend-label',
  [VERIFY_STEP]: "#backend-review-heading",
};

interface BackendSetupDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  /** An existing backend opens straight on its settings; `null` starts the guided setup. */
  readonly initialConfig: BackendConfig | null;
  readonly existingIds: ReadonlySet<string>;
  readonly onSaved: (setup: BackendSetup, savedId: BackendId) => void;
  readonly onCloudAccountChange: () => void;
}

export function BackendSetupDialog(props: BackendSetupDialogProps) {
  return props.open ? <BackendSetupForm key={props.environmentId} {...props} /> : null;
}

function hasGatewayValues(draft: BackendFormDraft): boolean {
  return Boolean(draft.sshPort || draft.sshHostKeyAlias || draft.sshJumpHost);
}

function BackendSetupForm({
  open,
  onOpenChange,
  environmentId,
  machineLabel,
  initialConfig,
  existingIds,
  onSaved,
  onCloudAccountChange,
}: BackendSetupDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const canManage = useCanManageBackends(environmentId);
  const formRef = useRef<HTMLFormElement | null>(null);

  const isEditing = initialConfig !== null;
  const replaceId = initialConfig?.description.id;

  const [step, setStep] = useState(isEditing ? CONFIGURE_STEP : TYPE_STEP);
  const [draft, setDraft] = useState<BackendFormDraft>(() =>
    initialConfig ? draftFromBackendConfig(initialConfig) : createDefaultBackendDraft("local"),
  );
  const [lastQueueScheduler, setLastQueueScheduler] = useState<QueueScheduler>(
    () => (initialConfig ? queueSchedulerForKind(initialConfig.description.kind) : null) ?? "slurm",
  );
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    initialConfig ? hasAdvancedConfigValues(initialConfig) : false,
  );
  const [gatewayOpen, setGatewayOpen] = useState(() => hasGatewayValues(draft));
  const [probeOwnership, setProbeOwnership] = useState<ProbeOwnership>({});
  const [autofillDone, setAutofillDone] = useState(false);
  const [reviewedConfig, setReviewedConfig] = useState<BackendConfig | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testState, setTestState] = useState<{
    readonly fingerprint: string;
    readonly result: BackendTestResult;
  } | null>(null);

  const discovery = useLoaded(
    environmentId,
    () => getResearchClient().listSshHosts(environmentId),
    canManage,
  );
  const localProbe = discovery.data?.localProbe ?? null;

  const busy = testing || saving;
  const activeCard = backendCardForKind(draft.kind);
  const suggestedId = isEditing ? "" : suggestBackendId(draft.label, existingIds);
  const validation = validateAndBuildBackendConfig(
    { ...draft, id: draft.id.trim() || suggestedId },
    { existingIds, replaceId, resolve: m },
  );
  const currentFingerprint = JSON.stringify(validation.config);
  const testResult = testState?.result ?? null;
  const testStale = testState !== null && testState.fingerprint !== currentFingerprint;
  const verified = testResult?.healthy === true && !testStale;

  // A backend saved elsewhere can take this ID while the summary is open. Return to the fields.
  if (step === VERIFY_STEP && !validation.config && !busy) {
    setStep(CONFIGURE_STEP);
    setShowValidation(true);
    setAdvancedOpen(true);
    setSubmitError(Object.values(validation.errors)[0] ?? null);
  }

  const changeDraft = (change: (previous: BackendFormDraft) => BackendFormDraft) => {
    setDraft(change);
    setSubmitError(null);
  };

  const form: BackendForm = {
    draft,
    errors: showValidation ? placeBackendErrors(draft, validation.errors) : {},
    update: (field, value) => {
      changeDraft((prev) => updateDraftField(prev, field, value, localProbe));
      setProbeOwnership((prev) => claimProbedField(prev, field, value));
    },
  };

  const focusInForm = (selector: string) => {
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>(selector)?.focus();
    });
  };

  const openStep = (nextStep: number) => {
    // The clicked button may leave with its step. Park focus first, or the dialog reclaims it late.
    formRef.current?.focus({ preventScroll: true });
    // What the user has seen and moved on from is not filled in behind their back.
    if (step === CONFIGURE_STEP) setAutofillDone(true);
    setStep(nextStep);
    setSubmitError(null);
    focusInForm(STEP_FOCUS[nextStep]!);
  };

  const handleCardChange = (nextCard: BackendCardType) => {
    // An existing backend's values are its own, whatever this machine looks like.
    const current = isEditing
      ? { draft, ownership: probeOwnership }
      : clearLocalProbe({ draft, ownership: probeOwnership });
    setDraft(switchDraftKind(current.draft, kindForBackendCard(nextCard, lastQueueScheduler)));
    setProbeOwnership(current.ownership);
    setAutofillDone(false);
    setSubmitError(null);
    setShowValidation(false);
  };

  const ensureValidConfig = (): BackendConfig | null => {
    if (validation.config) return validation.config;
    setShowValidation(true);
    const fields = Object.keys(
      placeBackendErrors(draft, validation.errors),
    ) as ReadonlyArray<BackendFormField>;
    // A missing ID follows from a missing label, which is the field to fix.
    const idFollowsLabel = Boolean(validation.errors.label) && !draft.id.trim();
    if (
      fields.some(
        (field) => isAdvancedField(draft.kind, field) && !(field === "id" && idFollowsLabel),
      )
    ) {
      setAdvancedOpen(true);
    }
    if (fields.some(isGatewayField)) setGatewayOpen(true);
    focusInForm('[aria-invalid="true"]');
    return null;
  };

  const submit = async (mode: "test" | "save") => {
    if (!canManage || busy) return;
    const config = ensureValidConfig();
    if (!config) return;
    setSubmitError(null);
    try {
      if (mode === "test" || (!isEditing && !verified)) {
        setTestState(null);
        setTesting(true);
        const result = await getResearchClient().testBackend(config, environmentId);
        if (!formRef.current) return;
        setTesting(false);
        setTestState({ fingerprint: currentFingerprint, result });
        if (result.checks.some((check) => check.name === "workRoot" && !check.ok && check.detail)) {
          setAdvancedOpen(true);
        }
        if (mode === "test" || !result.healthy) {
          requestAnimationFrame(() => {
            formRef.current
              ?.querySelector("#backend-connection-test-heading")
              ?.scrollIntoView({ block: "center" });
          });
          return;
        }
      }
      setSaving(true);
      const setup = await getResearchClient().saveBackend(config, replaceId, environmentId);
      if (formRef.current) onOpenChange(false);
      // The backend exists either way, so its environment's list still has to refresh.
      onSaved(setup, config.description.id);
    } catch (error) {
      reportMutationError(error);
      if (!formRef.current) return;
      setTesting(false);
      setSaving(false);
      setSubmitError(errorMessage(error));
    }
  };

  // Every step's main button submits, so Enter in a field always means "continue".
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (isEditing || step === VERIFY_STEP) {
      void submit("save");
    } else if (step === TYPE_STEP) {
      if (draft.kind === "local" && localProbe && !autofillDone) {
        const filled = fillFromLocalProbe({ draft, ownership: probeOwnership }, localProbe);
        setDraft(filled.draft);
        setProbeOwnership(filled.ownership);
      }
      openStep(CONFIGURE_STEP);
    } else {
      const config = ensureValidConfig();
      if (!config) return;
      setReviewedConfig(config);
      openStep(VERIFY_STEP);
    }
  };

  // While a save runs, the new backend can already hold this ID, which must not blank the summary.
  const reviewConfig = validation.config ?? reviewedConfig;

  const steps = [
    gt({ context: "wizard step" })`Type`,
    gt({ context: "wizard step" })`Configure`,
    gt({ context: "wizard step" })`Verify`,
  ];

  const testPanel = (
    <BackendTestPanel
      testing={testing}
      disabled={!canManage || busy}
      testResult={testResult}
      testStale={testStale}
      onTest={() => void submit("test")}
    />
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) onOpenChange(nextOpen);
      }}
    >
      <WizardPopup
        size="wide"
        initialFocus={() =>
          formRef.current?.querySelector<HTMLElement>(
            isEditing ? "#backend-label" : STEP_FOCUS[TYPE_STEP]!,
          ) ?? true
        }
      >
        <form
          ref={formRef}
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col outline-none"
          onSubmit={handleSubmit}
          noValidate
        >
          <WizardHeader
            title={isEditing ? <T>Edit compute backend</T> : <T>Add compute</T>}
            description={
              isEditing ? (
                <T>Changes apply to new jobs. Test the connection before saving if you like.</T>
              ) : (
                <T>
                  <Var>{machineLabel}</Var> manages this compute and sends jobs to it.
                </T>
              )
            }
          >
            {isEditing ? null : (
              <WizardSteps
                steps={steps}
                currentStep={step}
                summaries={[m(BACKEND_CARD_LABELS[activeCard]), draft.label.trim() || null, null]}
                isStepDisabled={(index) => busy || index > step}
                onStepChange={(index) => {
                  if (index < step) openStep(index);
                }}
              />
            )}
          </WizardHeader>

          <WizardPanel key={step}>
            <div inert={busy} className="flex min-w-0 flex-col gap-4">
              {step === TYPE_STEP ? (
                <BackendTypeStep
                  value={activeCard}
                  machineLabel={machineLabel}
                  localProbe={localProbe}
                  onChange={handleCardChange}
                />
              ) : step === VERIFY_STEP && reviewConfig ? (
                <>
                  <BackendReviewSummary config={reviewConfig} machineLabel={machineLabel} />
                  {testPanel}
                </>
              ) : (
                <>
                  {isEditing ? (
                    <Field id="backend-type" label={<T>Backend type</T>}>
                      <Select
                        value={activeCard}
                        onValueChange={(next) => {
                          if (next && next !== activeCard) handleCardChange(next);
                        }}
                      >
                        <SelectTrigger id="backend-type">
                          <SelectValue>{m(BACKEND_CARD_LABELS[activeCard])}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {BACKEND_CARD_TYPES.map((card) => (
                            <SelectItem key={card} value={card}>
                              {m(BACKEND_CARD_LABELS[card])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </Field>
                  ) : null}
                  <BackendEssentialFields
                    form={form}
                    environmentId={environmentId}
                    machineLabel={machineLabel}
                    canManage={canManage}
                    discovery={discovery}
                    queueScheduler={queueSchedulerForKind(draft.kind) ?? lastQueueScheduler}
                    gatewayOpen={gatewayOpen}
                    onGatewayOpenChange={setGatewayOpen}
                    onUseDetected={() => {
                      if (!localProbe) return;
                      const applied = applyLocalProbe(
                        { draft, ownership: probeOwnership },
                        localProbe,
                      );
                      setDraft(applied.draft);
                      setProbeOwnership(applied.ownership);
                      setAutofillDone(true);
                      setSubmitError(null);
                    }}
                    onSelectSavedHost={(host) =>
                      changeDraft((prev) => selectSavedSshHost(prev, host))
                    }
                    onQueueSchedulerChange={(scheduler) => {
                      setLastQueueScheduler(scheduler);
                      changeDraft((prev) => switchDraftKind(prev, scheduler));
                    }}
                    onCloudProviderChange={(provider) =>
                      changeDraft((prev) => switchCloudProvider(prev, provider))
                    }
                    onCloudAccountChange={() => {
                      setTestState(null);
                      onCloudAccountChange();
                    }}
                    onSelectCloudGpu={(gpu) =>
                      changeDraft((prev) => applyCloudGpuSelection(prev, gpu))
                    }
                  />
                  <Separator />
                  <BackendAdvancedFields
                    form={form}
                    suggestedId={suggestedId}
                    open={advancedOpen}
                    onOpenChange={setAdvancedOpen}
                  />
                  {isEditing ? testPanel : null}
                </>
              )}
            </div>
          </WizardPanel>

          {submitError ? (
            <div className="px-6 pt-4">
              <Alert variant="error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            </div>
          ) : null}

          <WizardFooter
            leading={
              <DialogClose render={<Button variant="ghost-muted" type="button" disabled={busy} />}>
                <T>Cancel</T>
              </DialogClose>
            }
          >
            {!isEditing && step > TYPE_STEP ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => openStep(step - 1)}
              >
                <T>Back</T>
              </Button>
            ) : null}
            <DialogAction type="submit" disabled={!canManage || busy}>
              {testing ? (
                <T>Testing…</T>
              ) : saving ? (
                <T>Saving…</T>
              ) : isEditing ? (
                <T>Save changes</T>
              ) : step !== VERIFY_STEP ? (
                <T>Next</T>
              ) : verified ? (
                <T>Save</T>
              ) : (
                <T>Verify &amp; save</T>
              )}
            </DialogAction>
          </WizardFooter>
        </form>
      </WizardPopup>
    </Dialog>
  );
}
