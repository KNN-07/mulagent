import { BackendId, type BackendConfig } from "@t3tools/contracts/research";
import { describe, expect, it } from "vite-plus/test";

import {
  applyCloudGpuSelection,
  backendCardForKind,
  claimField,
  clearLocalProbe,
  createDefaultBackendDraft,
  draftFromBackendConfig,
  fillFromLocalProbe,
  hasAdvancedConfigValues,
  isAdvancedField,
  isQueueKind,
  kindForBackendCard,
  parseConfiguredNetworks,
  queueSchedulerForKind,
  suggestBackendId,
  switchCloudProvider,
  switchDraftKind,
  validateAndBuildBackendConfig,
  validateBackendConfigRules,
} from "./backendSetup.logic";
import { MockResearchClient } from "./mockClient";

describe("backendSetup.logic", () => {
  it("uses the whole HF rental shape and drops RunPod-only settings", () => {
    const hf = switchCloudProvider(
      {
        ...createDefaultBackendDraft("cloud"),
        id: "rent",
        label: "Rent",
        defaultImage: "train:v1",
        endpoint: "serverless",
        isolatedNetwork: true,
      },
      "hf",
    );
    const result = validateAndBuildBackendConfig(
      applyCloudGpuSelection(hf, {
        id: "l4x4",
        displayName: "4x L4",
        quantity: 4,
        usdPerGpuHour: 0.86,
        memoryGb: 24,
      }),
    );
    expect(result.errors).toEqual({});
    expect(result.config).toMatchObject({
      cloudProvider: "hf",
      description: { gpusTotal: 4, accelerator: "l4x4", usdPerGpuHour: 0.86 },
      gpuMemGb: 24,
    });
    expect(result.config?.endpoint).toBeUndefined();
    expect(result.config?.isolatedNetwork).toBeUndefined();
  });

  it("builds a valid local backend config with sensible defaults and healthy: true", () => {
    const base = createDefaultBackendDraft("local");
    expect(base.workRoot).toBe("/var/tmp/mulagent-jobs");
    expect(base.maxConcurrent).toBe("2");

    expect(
      validateAndBuildBackendConfig({ ...base, id: "local", label: "Lab" }).errors.containerRuntime,
    ).toBeTruthy();
    expect(suggestBackendId("Lab CPU", new Set(["lab-cpu", "lab-cpu-2"]))).toBe("lab-cpu-3");
    const result = validateAndBuildBackendConfig({
      ...base,
      id: "local-box",
      label: "Local workstation",
      containerRuntime: "docker",
      defaultImage: "research:cpu",
    });

    expect(result.errors).toEqual({});
    expect(result.config).toEqual({
      description: {
        id: BackendId.make("local-box"),
        kind: "local",
        label: "Local workstation",
        gpusTotal: 0,
        preemptible: false,
        usdPerGpuHour: 0,
        healthy: true,
      },
      workRoot: "/var/tmp/mulagent-jobs",
      maxConcurrent: 2,
      spendCapUsd: 0,
      containerRuntime: "docker",
      defaultImage: "research:cpu",
    });
    expect(validateBackendConfigRules(result.config!)).toBeNull();
  });

  it("enforces POSIX workRoot, positive maxConcurrent, finite non-negative numbers, and duplicate IDs", () => {
    const existingIds = new Set(["taken-id"]);
    const bad = validateAndBuildBackendConfig(
      {
        ...createDefaultBackendDraft("local"),
        id: "taken-id",
        label: "",
        workRoot: "/var/tmp/../escape",
        maxConcurrent: "0",
        spendCapUsd: "-1",
        gpusTotal: "1.5",
        usdPerGpuHour: "-0.5",
      },
      { existingIds },
    );
    expect(bad.config).toBeNull();
    expect(bad.errors.id).toMatch(/already uses/i);
    expect(bad.errors.label).toBeTruthy();
    expect(bad.errors.workRoot).toBeTruthy();
    expect(bad.errors.maxConcurrent).toBeTruthy();
    expect(bad.errors.spendCapUsd).toBeTruthy();
    expect(bad.errors.gpusTotal).toBeTruthy();
    expect(bad.errors.usdPerGpuHour).toBeTruthy();

    // Relative or Windows paths are rejected.
    const rel = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("local"),
      id: "ok-id",
      label: "Local",
      workRoot: "relative/path",
    });
    expect(rel.config).toBeNull();
    expect(rel.errors.workRoot).toBeTruthy();

    // Editing an existing backend allows keeping its own replaceId.
    const editSameId = validateAndBuildBackendConfig(
      {
        ...createDefaultBackendDraft("local"),
        id: "taken-id",
        label: "Updated",
        allowBare: true,
      },
      { existingIds, replaceId: BackendId.make("taken-id") },
    );
    expect(editSameId.errors).toEqual({});
    expect(editSameId.config?.description.id).toBe("taken-id");
  });

  it("round trips gateway settings and rejects unsafe destinations before save", () => {
    const draft = {
      ...createDefaultBackendDraft("ssh"),
      id: "ntu",
      label: "GPU",
      allowBare: true,
      host: "alice@127.0.0.1",
      sshPort: "2201",
      sshHostKeyAlias: "192.0.2.20",
      sshJumpHost: "alice@ntu-gateway:22,internal",
    };
    const { config } = validateAndBuildBackendConfig(draft);
    expect(config).toMatchObject({
      sshPort: 2201,
      sshHostKeyAlias: draft.sshHostKeyAlias,
      sshJumpHost: draft.sshJumpHost,
    });
    const loaded = draftFromBackendConfig(config!);
    expect(validateAndBuildBackendConfig(loaded).config).toEqual(config);
    expect(
      validateAndBuildBackendConfig({
        ...loaded,
        sshPort: "",
        sshHostKeyAlias: "",
        sshJumpHost: "",
      }).config?.sshPort,
    ).toBeUndefined();
    expect(
      validateAndBuildBackendConfig(switchDraftKind(loaded, "local")).config?.sshJumpHost,
    ).toBeUndefined();
    expect(
      validateAndBuildBackendConfig({
        ...loaded,
        sshPort: " 2201 ",
        sshHostKeyAlias: " 192.0.2.20\n",
        sshJumpHost: " alice@ntu-gateway:22,internal ",
      }).config,
    ).toEqual(config);
    for (const sshPort of ["65536", "0", "2.2", "2e2", "2 2"]) {
      expect(validateAndBuildBackendConfig({ ...draft, sshPort }).errors.sshPort).toBeTruthy();
    }
    expect(
      validateAndBuildBackendConfig({
        ...draft,
        sshJumpHost: "gateway,-V",
        sshHostKeyAlias: "alias value",
      }).errors,
    ).toMatchObject({ sshJumpHost: expect.any(String), sshHostKeyAlias: expect.any(String) });
  });

  it("validates SSH host, Kubernetes workspaceClaim, and Cloud / RunPod rules", () => {
    const badSsh = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("ssh"),
      id: "ssh-1",
      label: "GPU box",
      host: "bad host with spaces",
    });
    expect(badSsh.config).toBeNull();
    expect(badSsh.errors.host).toBeTruthy();

    const goodSsh = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("ssh"),
      id: "ssh-1",
      label: "GPU box",
      host: "alice@gpu01.example.com",
      allowBare: true,
    });
    expect(goodSsh.errors).toEqual({});
    expect(goodSsh.config?.host).toBe("alice@gpu01.example.com");

    const badK8s = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("kubernetes"),
      id: "k8s-1",
      label: "Cluster",
      workspaceClaim: "",
    });
    expect(badK8s.config).toBeNull();
    expect(badK8s.errors.workspaceClaim).toBeTruthy();

    const ray = {
      ...switchDraftKind(draftFromBackendConfig(goodSsh.config!), "ray"),
      host: "ray-head",
    };
    expect(validateAndBuildBackendConfig(ray).errors.allowBare).toBeTruthy();
    expect(validateAndBuildBackendConfig({ ...ray, allowBare: true }).config).toMatchObject({
      endpoint: "http://127.0.0.1:8265",
      host: "ray-head",
      allowBare: true,
    });

    const badRunpod = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("cloud"),
      id: "rp-1",
      label: "RunPod",
      cloudProvider: "runpod",
      endpoint: "bad endpoint!",
      defaultImage: "",
      gpusTotal: "1",
      accelerator: "",
      nodes: "2",
      host: "should-be-stripped.example.com",
    });
    expect(badRunpod.config).toBeNull();
    expect(badRunpod.errors.endpoint).toBeTruthy();
    expect(badRunpod.errors.defaultImage).toBeTruthy();
    expect(badRunpod.errors.accelerator).toBeTruthy();
    expect(badRunpod.errors.nodes).toBeTruthy();

    const goodRunpod = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("cloud"),
      id: "rp-1",
      label: "RunPod",
      cloudProvider: "runpod",
      endpoint: "ep_123-abc",
      isolatedNetwork: true,
      defaultImage: "pytorch/pytorch:2.4.0",
      gpusTotal: "1",
      accelerator: "A100 80GB",
      nodes: "1",
      host: "ignored.example.com",
    });
    expect(goodRunpod.errors).toEqual({});
    expect(goodRunpod.config?.host).toBeUndefined();
    expect(goodRunpod.config?.endpoint).toBe("ep_123-abc");
    expect(goodRunpod.config?.description.nodes).toBe(1);
    expect(validateBackendConfigRules(goodRunpod.config!)).toBeNull();
  });

  it("rejects networks outside the configured runtime and invalid retry counts", () => {
    const draft = {
      ...createDefaultBackendDraft(),
      id: "local",
      label: "Local",
      network: "jobs",
      networks: "jobs",
      preemptionRetries: "-1",
    };
    expect(validateAndBuildBackendConfig(draft).errors).toMatchObject({
      network: expect.any(String),
      preemptionRetries: expect.any(String),
    });
    expect(
      validateAndBuildBackendConfig({
        ...draft,
        containerRuntime: "docker",
        networks: "other",
        preemptionRetries: "1.5",
      }).errors,
    ).toMatchObject({
      network: expect.any(String),
      preemptionRetries: expect.any(String),
    });
  });

  it("round-trips a BackendConfig through draftFromBackendConfig and updates kind defaults cleanly", () => {
    const original: BackendConfig = {
      description: {
        id: BackendId.make("slurm-main"),
        kind: "slurm",
        label: "Slurm Main",
        accelerator: "H100 80GB",
        gpusTotal: 16,
        nodes: 2,
        maxWallHours: 48,
        preemptible: true,
        usdPerGpuHour: 3.5,
        healthy: true,
      },
      workRoot: "/scratch/jobs",
      maxConcurrent: 6,
      spendCapUsd: 500,
      host: "user@login.cluster.edu",
      preemptionRetries: 0,
      network: "bridge",
      allowBare: false,
      isolatedNetwork: false,
      defaultImage: "research:test",
      partition: "gpu",
      account: "lab",
      qos: "high",
      gpusPerNode: 8,
      baseUsdPerHour: 0.25,
      gpuMemGb: 80,
      cpusPerNode: 64,
      memGbPerNode: 512,
      queueMinutesPerJob: 5,
      containerRuntime: "podman",
      networks: ["bridge", "host"],
    };

    expect(hasAdvancedConfigValues(original)).toBe(true);
    const draft = draftFromBackendConfig(original);
    const rebuilt = validateAndBuildBackendConfig(draft);
    expect(rebuilt.errors).toEqual({});
    expect(rebuilt.config).toEqual(original);

    const switched = switchDraftKind(createDefaultBackendDraft("local"), "slurm");
    expect(switched.kind).toBe("slurm");
    expect(switched.workRoot).toBe("/scratch/mulagent-jobs");
    expect(switched.maxConcurrent).toBe("4");
  });

  it("ignores Slurm-only fields on non-Slurm kinds and aligns advanced field metadata", () => {
    const slurmWithInvalidTokens = {
      ...createDefaultBackendDraft("slurm"),
      id: "local-1",
      label: "Local",
      partition: "bad partition!",
      account: "bad account!",
      qos: "bad qos!",
    };
    const switchedToLocal = switchDraftKind(slurmWithInvalidTokens, "local");
    const built = validateAndBuildBackendConfig({ ...switchedToLocal, allowBare: true });
    expect(built.errors).toEqual({});
    expect(built.config?.partition).toBeUndefined();
    expect(built.config?.account).toBeUndefined();
    expect(built.config?.qos).toBeUndefined();

    expect(parseConfiguredNetworks(" bridge, host , bridge, , ")).toEqual(["bridge", "host"]);
    expect(isAdvancedField("local", "network")).toBe(true);
    expect(isAdvancedField("local", "preemptionRetries")).toBe(true);
    expect(
      hasAdvancedConfigValues({
        ...built.config!,
        containerRuntime: "docker",
        networks: ["bridge"],
        network: "bridge",
      }),
    ).toBe(true);
    expect(hasAdvancedConfigValues(built.config!)).toBe(false);
  });

  it("fills detected hardware only where the user has not, and takes back only what it filled", () => {
    const probe = {
      gpusDetected: 2,
      accelerator: "NVIDIA RTX 4090",
      dockerAvailable: false,
      podmanAvailable: true,
      defaultWorkRoot: "/data/jobs",
    };
    // Zero is also the default, so only ownership can tell that the user chose it.
    const draft = { ...createDefaultBackendDraft("local"), label: "Box", gpusTotal: "0" };
    const typed = { draft, ownership: claimField({}, "gpusTotal", "0") };
    const filled = fillFromLocalProbe(typed, probe);
    expect(filled.draft).toMatchObject({
      gpusTotal: "0",
      accelerator: "NVIDIA RTX 4090",
      containerRuntime: "podman",
      workRoot: "/data/jobs",
    });
    expect(clearLocalProbe(filled)).toEqual(typed);

    // One GPU is also the SSH default, which must not turn it back into this machine's zero.
    const oneGpu = { ...draft, gpusTotal: "1" };
    for (const owned of ["all", claimField({}, "gpusTotal", "1")] as const) {
      const remote = switchDraftKind(oneGpu, "ssh", owned);
      expect(switchDraftKind(remote, "local", owned).gpusTotal).toBe("1");
    }

    // A value the user confirmed stays, even when it equals what the probe found.
    const confirmed = {
      ...filled,
      ownership: claimField(filled.ownership, "accelerator", "NVIDIA RTX 4090"),
    };
    expect(clearLocalProbe(confirmed).draft.accelerator).toBe("NVIDIA RTX 4090");
    const withImage = {
      ...filled,
      ownership: claimField(filled.ownership, "defaultImage", "train:v1"),
    };
    expect(clearLocalProbe(withImage).draft.containerRuntime).toBe("podman");
  });

  it("supports save, edit, remove, active-job protection, test, and reload in MockResearchClient", async () => {
    const client = new MockResearchClient(undefined, {
      configError: "YAML syntax error on line 4",
    });

    const initialSetup = await client.getBackendSetup();
    expect(initialSetup.configError).toBe("YAML syntax error on line 4");
    expect(initialSetup.configs.length).toBe(3);

    const reloaded = await client.reloadBackends();
    expect(reloaded.configError).toBeUndefined();

    // Removing a backend with active jobs rejects with a clear error.
    await expect(client.removeBackend(BackendId.make("slurm-taisp"))).rejects.toThrow(
      /active jobs/i,
    );

    // Add a new local backend, test it, edit it, then remove it.
    const addedConfig = validateAndBuildBackendConfig({
      ...createDefaultBackendDraft("local"),
      allowBare: true,
      id: "local-dev",
      label: "Dev box",
      gpusTotal: "2",
      accelerator: "RTX 4090",
    }).config!;

    expect((await client.testBackend({ ...addedConfig, allowBare: false })).healthy).toBe(false);
    const testRes = await client.testBackend(addedConfig);
    expect(testRes.healthy).toBe(true);
    expect(testRes.checks.length).toBe(4);
    expect(testRes.description?.gpusFree).toBe(2);

    const afterAdd = await client.saveBackend(addedConfig);
    expect(afterAdd.configs.some((c) => c.description.id === "local-dev")).toBe(true);

    const renamed: BackendConfig = {
      ...addedConfig,
      description: {
        ...addedConfig.description,
        id: BackendId.make("local-dev-v2"),
        label: "Dev box v2",
      },
    };
    const afterEdit = await client.saveBackend(renamed, BackendId.make("local-dev"));
    expect(afterEdit.configs.some((c) => c.description.id === "local-dev")).toBe(false);
    expect(afterEdit.configs.some((c) => c.description.id === "local-dev-v2")).toBe(true);

    const afterRemove = await client.removeBackend(BackendId.make("local-dev-v2"));
    expect(afterRemove.configs.some((c) => c.description.id === "local-dev-v2")).toBe(false);
  });

  it("maps all BackendKinds to the four UI cards and queue schedulers", () => {
    expect(backendCardForKind("local")).toBe("local");
    expect(backendCardForKind("ssh")).toBe("ssh");
    expect(backendCardForKind("slurm")).toBe("queue");
    expect(backendCardForKind("pbs")).toBe("queue");
    expect(backendCardForKind("kubernetes")).toBe("queue");
    expect(backendCardForKind("cloud")).toBe("cloud");

    expect(queueSchedulerForKind("slurm")).toBe("slurm");
    expect(queueSchedulerForKind("pbs")).toBe("pbs");
    expect(queueSchedulerForKind("ray")).toBe("ray");
    expect(queueSchedulerForKind("kubernetes")).toBe("kubernetes");
    expect(queueSchedulerForKind("local")).toBeNull();
    expect(queueSchedulerForKind("ssh")).toBeNull();
    expect(queueSchedulerForKind("cloud")).toBeNull();

    expect(isQueueKind("pbs")).toBe(true);
    expect(isQueueKind("cloud")).toBe(false);

    expect(kindForBackendCard("local")).toBe("local");
    expect(kindForBackendCard("ssh")).toBe("ssh");
    expect(kindForBackendCard("queue")).toBe("slurm");
    expect(kindForBackendCard("queue", "pbs")).toBe("pbs");
    expect(kindForBackendCard("queue", "kubernetes")).toBe("kubernetes");
    expect(kindForBackendCard("cloud")).toBe("cloud");
  });

  it("fills accelerator, gpuMemGb, and usdPerGpuHour when picking a cloud GPU and supports Colab rules", () => {
    const baseRunpod = createDefaultBackendDraft("cloud");
    expect(baseRunpod.cloudProvider).toBe("runpod");
    expect(isAdvancedField("cloud", "workRoot")).toBe(true);
    expect(isAdvancedField("cloud", "accelerator")).toBe(true);
    expect(isAdvancedField("cloud", "usdPerGpuHour")).toBe(true);

    const pickedRunpod = applyCloudGpuSelection(baseRunpod, {
      id: "NVIDIA L4",
      displayName: "L4",
      memoryGb: 24,
      usdPerGpuHour: 0.741600000001,
    });
    expect(pickedRunpod.accelerator).toBe("NVIDIA L4");
    expect(pickedRunpod.gpuMemGb).toBe("24");
    expect(pickedRunpod.usdPerGpuHour).toBe("0.7416");
    expect(pickedRunpod.gpusTotal).toBe("1");

    // Switching to Colab clears container image, pins 1 GPU, and rejects unsupported GPUs.
    const switchedToColab = switchCloudProvider(
      {
        ...pickedRunpod,
        id: "colab-t4",
        label: "Google Colab",
        endpoint: "ep-1",
        defaultImage: "pytorch/pytorch:2.4.0",
        isolatedNetwork: true,
        gpusTotal: "2",
      },
      "colab",
    );
    expect(switchedToColab.cloudProvider).toBe("colab");
    expect(switchedToColab.defaultImage).toBe("");
    expect(switchedToColab.endpoint).toBe("");
    expect(switchedToColab.isolatedNetwork).toBeUndefined();
    expect(switchedToColab.gpusTotal).toBe("1");
    expect(switchedToColab.accelerator).toBe("");
    expect(switchedToColab.gpuMemGb).toBe("");
    expect(switchedToColab.usdPerGpuHour).toBe(baseRunpod.usdPerGpuHour);

    // Missing Colab GPU fails validation.
    const missingGpu = validateAndBuildBackendConfig(switchedToColab);
    expect(missingGpu.config).toBeNull();
    expect(missingGpu.errors.accelerator).toBeTruthy();

    // Picking a Colab GPU with no per-GPU USD rate keeps positive hourly rate and passes validation.
    const pickedColab = applyCloudGpuSelection(switchedToColab, {
      id: "T4",
      displayName: "T4",
    });
    expect(pickedColab.accelerator).toBe("T4");
    expect(pickedColab.gpuMemGb).toBe("");
    expect(Number(pickedColab.usdPerGpuHour)).toBeGreaterThan(0);

    const builtColab = validateAndBuildBackendConfig(pickedColab);
    expect(builtColab.errors).toEqual({});
    expect(builtColab.config?.cloudProvider).toBe("colab");
    expect(builtColab.config?.defaultImage).toBeUndefined();
    expect(builtColab.config?.description.accelerator).toBe("T4");
    expect(builtColab.config?.description.gpusTotal).toBe(1);
    expect(validateBackendConfigRules(builtColab.config!)).toBeNull();

    // Zero rate or unsupported GPU fails Colab validation.
    const badColab = validateAndBuildBackendConfig({
      ...pickedColab,
      accelerator: "RTX 4090",
      usdPerGpuHour: "0",
    });
    expect(badColab.config).toBeNull();
    expect(badColab.errors.accelerator).toBeTruthy();
    expect(badColab.errors.usdPerGpuHour).toBeTruthy();
  });

  it("round-trips PBS, Kubernetes, Modal, RunPod, and Colab configs cleanly on edit", () => {
    const configs: ReadonlyArray<BackendConfig> = [
      {
        description: {
          id: BackendId.make("pbs-main"),
          kind: "pbs",
          label: "PBS Cluster",
          accelerator: "A100",
          gpusTotal: 8,
          preemptible: false,
          usdPerGpuHour: 2.5,
          healthy: true,
        },
        workRoot: "/scratch/mulagent-jobs",
        maxConcurrent: 4,
        spendCapUsd: 200,
        host: "user@pbs.example.edu",
      },
      {
        description: {
          id: BackendId.make("k8s-main"),
          kind: "kubernetes",
          label: "K8s Cluster",
          accelerator: "L4",
          gpusTotal: 4,
          preemptible: false,
          usdPerGpuHour: 1.5,
          healthy: true,
        },
        workRoot: "/workspace/mulagent-jobs",
        maxConcurrent: 4,
        spendCapUsd: 200,
        namespace: "ml-prod",
        workspaceClaim: "shared-pvc",
        defaultImage: "pytorch/pytorch:2.4.0",
        isolatedNetwork: true,
      },
      {
        description: {
          id: BackendId.make("cloud-colab"),
          kind: "cloud",
          label: "Colab T4",
          accelerator: "T4",
          gpusTotal: 1,
          preemptible: true,
          usdPerGpuHour: 0.5,
          healthy: true,
        },
        workRoot: "/var/tmp/mulagent-jobs",
        maxConcurrent: 1,
        spendCapUsd: 50,
        cloudProvider: "colab",
      },
    ];

    for (const original of configs) {
      const draft = draftFromBackendConfig(original);
      const rebuilt = validateAndBuildBackendConfig(draft);
      expect(rebuilt.errors).toEqual({});
      expect(rebuilt.config).toEqual(original);
    }
  });
});
