import { BackendId, type BackendConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createDefaultBackendDraft,
  draftFromBackendConfig,
  hasAdvancedConfigValues,
  isAdvancedField,
  parseConfiguredNetworks,
  switchDraftKind,
  validateAndBuildBackendConfig,
  validateBackendConfigRules,
} from "./backendSetup.logic";
import { MockResearchClient } from "./mockClient";

describe("backendSetup.logic", () => {
  it("builds a valid local backend config with sensible defaults and healthy: true", () => {
    const base = createDefaultBackendDraft("local");
    expect(base.workRoot).toBe("/var/tmp/mulagent-jobs");
    expect(base.maxConcurrent).toBe("2");

    const result = validateAndBuildBackendConfig({
      ...base,
      id: "local-box",
      label: "Local workstation",
      containerRuntime: "docker",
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
      },
      { existingIds, replaceId: BackendId.make("taken-id") },
    );
    expect(editSameId.errors).toEqual({});
    expect(editSameId.config?.description.id).toBe("taken-id");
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
    const built = validateAndBuildBackendConfig(switchedToLocal);
    expect(built.errors).toEqual({});
    expect(built.config?.partition).toBeUndefined();
    expect(built.config?.account).toBeUndefined();
    expect(built.config?.qos).toBeUndefined();

    expect(parseConfiguredNetworks(" bridge, host , bridge, , ")).toEqual(["bridge", "host"]);
    expect(isAdvancedField("local", "network")).toBe(false);
    expect(isAdvancedField("local", "preemptionRetries")).toBe(true);
    expect(
      hasAdvancedConfigValues({
        ...built.config!,
        containerRuntime: "docker",
        networks: ["bridge"],
        network: "bridge",
      }),
    ).toBe(false);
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
});
