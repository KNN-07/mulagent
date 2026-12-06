import "~/index.css";

import {
  BackendId,
  EnvironmentId,
  type BackendConfig,
  type BackendDescription,
  type BackendSetup,
  type BackendTestResult,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ComputeView } from "./ComputeView";
import { createSeedBackendConfigs } from "./fixtures/mockSeedData";
import { MockResearchClient } from "./mockClient";

const mockListeners = new Set<() => void>();

function notifyMockStore() {
  mockState.version += 1;
  for (const listener of mockListeners) listener();
}

function subscribeMockStore(listener: () => void) {
  mockListeners.add(listener);
  return () => {
    mockListeners.delete(listener);
  };
}

const mockState: {
  version: number;
  backends: ReadonlyArray<BackendDescription>;
  backendSetup: BackendSetup;
  canReadBackendSetup: boolean;
  canManageBackends: boolean;
  mockClient: MockResearchClient | null;
  saveBackend: ReturnType<typeof vi.fn>;
  removeBackend: ReturnType<typeof vi.fn>;
  testBackend: ReturnType<typeof vi.fn>;
  reloadBackends: ReturnType<typeof vi.fn>;
} = {
  version: 0,
  backends: [],
  backendSetup: { configs: [] },
  canReadBackendSetup: true,
  canManageBackends: true,
  mockClient: null,
  saveBackend: vi.fn(),
  removeBackend: vi.fn(),
  testBackend: vi.fn(),
  reloadBackends: vi.fn(),
};

vi.mock("./researchStore", () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  getResearchClient: () => ({
    saveBackend: mockState.saveBackend,
    removeBackend: mockState.removeBackend,
    testBackend: mockState.testBackend,
    reloadBackends: mockState.reloadBackends,
  }),
  reportMutationError: vi.fn(),
  refreshResearchBackends: () => {
    if (!mockState.mockClient) return;
    void mockState.mockClient.listBackends().then((backends) => {
      mockState.backends = backends;
      notifyMockStore();
    });
  },
  refreshResearchBackendSetup: () => {
    if (!mockState.mockClient) return;
    void mockState.mockClient.getBackendSetup().then((setup) => {
      mockState.backendSetup = setup;
      notifyMockStore();
    });
  },
  useResearchProjects: () => ({
    status: "ready" as const,
    data: [],
    error: null,
    stale: false,
    byT3ProjectId: new Map(),
    byResearchId: new Map(),
  }),
  useResearchActivity: () => ({
    status: "ready" as const,
    data: {
      runningAgents: 0,
      runningLoops: 0,
      runningJobs: 0,
      queuedJobs: 0,
      threads: [],
      jobs: [],
    },
    error: null,
    stale: false,
  }),
  useResearchBackends: () => {
    useSyncExternalStore(subscribeMockStore, () => mockState.version);
    return {
      status: "ready" as const,
      data: mockState.backends,
      error: null,
      stale: false,
    };
  },
  useResearchBackendSetup: (
    _envId?: EnvironmentId | null,
    options?: { readonly enabled?: boolean },
  ) => {
    useSyncExternalStore(subscribeMockStore, () => mockState.version);
    if (options?.enabled === false) {
      return { status: "denied" as const, data: null, error: null, stale: false };
    }
    return {
      status: "ready" as const,
      data: mockState.backendSetup,
      error: null,
      stale: false,
    };
  },
}));

vi.mock("./rpcClient", () => ({
  useCanReadBackendSetup: () => mockState.canReadBackendSetup,
  useCanManageBackends: () => mockState.canManageBackends,
}));

function setupCompute(options?: {
  readonly backendConfigs?: ReadonlyArray<BackendConfig>;
  readonly configError?: string;
  readonly canReadSetup?: boolean;
  readonly canManage?: boolean;
}) {
  mockListeners.clear();
  mockState.version = 0;
  const configs = options?.backendConfigs ?? [];
  const client = new MockResearchClient(undefined, {
    backendConfigs: configs,
    configError: options?.configError,
  });
  mockState.mockClient = client;
  mockState.backends = configs.map((config) => config.description);
  mockState.backendSetup = {
    configs: [...configs],
    ...(options?.configError ? { configError: options.configError } : {}),
  };
  mockState.canReadBackendSetup = options?.canReadSetup ?? true;
  mockState.canManageBackends = options?.canManage ?? true;
  mockState.saveBackend = vi.fn(
    (config: BackendConfig, replaceId?: BackendId, envId?: EnvironmentId) =>
      client.saveBackend(config, replaceId, envId),
  );
  mockState.removeBackend = vi.fn((backendId: BackendId, envId?: EnvironmentId) =>
    client.removeBackend(backendId, envId),
  );
  mockState.testBackend = vi.fn((config: BackendConfig, envId?: EnvironmentId) =>
    client.testBackend(config, envId),
  );
  mockState.reloadBackends = vi.fn((envId?: EnvironmentId) => client.reloadBackends(envId));
  return client;
}

describe("ComputeView setup workflows", () => {
  it("adds a local compute backend from the empty state CTA and renders it in the list", async () => {
    setupCompute({ backendConfigs: [] });
    const envId = EnvironmentId.make("env-local");

    await using screen = await render(<ComputeView environmentId={envId} />);
    await expect
      .element(screen.getByText("No compute backends configured on this environment."))
      .toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Add compute backend" }));
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("heading", { name: "Add compute backend" }))
      .toBeInTheDocument();

    await expect
      .element(dialog.getByLabelText("Workspace root"))
      .toHaveValue("/var/tmp/mulagent-jobs");
    await expect.element(dialog.getByLabelText("Max concurrent")).toHaveValue(2);

    await userEvent.type(dialog.getByLabelText("Backend ID"), "local-workstation");
    await userEvent.type(dialog.getByLabelText("Display label"), "Local Workstation");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await userEvent.click(dialog.getByRole("switch", { name: "Preemptible capacity" }));
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await userEvent.type(dialog.getByLabelText("Retries after preemption"), "3");

    await userEvent.click(dialog.getByRole("button", { name: "Add backend" }));

    await expect.element(screen.getByText("Local Workstation").first()).toBeInTheDocument();
    expect(mockState.saveBackend).toHaveBeenCalledTimes(1);
    const savedConfig = mockState.saveBackend.mock.calls[0]![0] as BackendConfig;
    expect(savedConfig.description.id).toBe("local-workstation");
    expect(savedConfig.description.kind).toBe("local");
    expect(savedConfig.description.healthy).toBe(true);
    expect(savedConfig.workRoot).toBe("/var/tmp/mulagent-jobs");
    expect(savedConfig.maxConcurrent).toBe(2);
    expect(savedConfig.allowBare).toBe(true);
    expect(savedConfig.preemptionRetries).toBe(3);
  });

  it("shows failed test checks with details, not-run subsequent checks, and detected capacity", async () => {
    setupCompute({ backendConfigs: [] });
    const failedResult: BackendTestResult = {
      healthy: false,
      checks: [
        { name: "config", ok: true },
        { name: "connection", ok: true },
        {
          name: "workRoot",
          ok: false,
          detail: "Permission denied creating /var/tmp/mulagent-jobs",
        },
        { name: "capacity", ok: false },
      ],
      description: {
        id: BackendId.make("local-box"),
        kind: "local",
        label: "Local Box",
        gpusTotal: 4,
        gpusFree: 3,
        preemptible: false,
        usdPerGpuHour: 0,
        queueDepth: 1,
        healthy: false,
      },
    };
    mockState.testBackend.mockResolvedValueOnce(failedResult);

    const envId = EnvironmentId.make("env-test");
    await using screen = await render(<ComputeView environmentId={envId} />);

    await userEvent.click(screen.getByRole("button", { name: "Add backend" }));
    const dialog = page.getByRole("dialog");
    await userEvent.type(dialog.getByLabelText("Backend ID"), "local-box");
    await userEvent.type(dialog.getByLabelText("Display label"), "Local Box");

    await userEvent.click(dialog.getByRole("button", { name: "Test connection" }));

    await expect
      .element(dialog.getByText("Permission denied creating /var/tmp/mulagent-jobs"))
      .toBeInTheDocument();
    await expect.element(dialog.getByText("Checks failed")).toBeInTheDocument();
    await expect.element(dialog.getByText("Not run")).toBeInTheDocument();
    await expect.element(dialog.getByText("3 / 4 GPUs free")).toBeInTheDocument();
    await expect.element(dialog.getByText("Queue depth: 1")).toBeInTheDocument();
  });

  it("edits a backend with replaceId, surfaces server remove errors inline, reloads on configError, and removes an idle backend", async () => {
    setupCompute({
      backendConfigs: createSeedBackendConfigs(),
      configError: "Invalid YAML at line 12",
    });

    const envId = EnvironmentId.make("env-edit");
    await using screen = await render(<ComputeView environmentId={envId} />);

    await expect.element(screen.getByText("Invalid YAML at line 12")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reload from file" }));
    expect(mockState.reloadBackends).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByText("Invalid YAML at line 12")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Edit local · laptop" }));
    const editDialog = page.getByRole("dialog");
    const labelInput = editDialog.getByLabelText("Display label");
    await expect.element(labelInput).toHaveValue("local · laptop");
    await userEvent.clear(labelInput);
    await userEvent.type(labelInput, "Local 4090");
    await userEvent.click(editDialog.getByRole("button", { name: "Save changes" }));

    await expect.element(screen.getByText("Local 4090").first()).toBeInTheDocument();
    expect(mockState.saveBackend).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.objectContaining({ id: "local-laptop", label: "Local 4090" }),
      }),
      "local-laptop",
      envId,
    );

    await userEvent.click(screen.getByRole("button", { name: "Remove slurm · taisp" }));
    const confirmDialog = page.getByRole("alertdialog");
    await userEvent.click(confirmDialog.getByRole("button", { name: "Remove backend" }));
    await expect.element(confirmDialog.getByText(/has active jobs/i)).toBeInTheDocument();
    await userEvent.click(confirmDialog.getByRole("button", { name: "Cancel" }));

    await userEvent.click(screen.getByRole("button", { name: "Remove Local 4090" }));
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Remove backend" }),
    );
    await expect.element(screen.getByText("Local 4090")).not.toBeInTheDocument();
  });

  it("hides backend setup mutations when the user lacks environment:maintain scope", async () => {
    setupCompute({
      backendConfigs: createSeedBackendConfigs(),
      canReadSetup: false,
      canManage: false,
    });

    const envId = EnvironmentId.make("env-readonly");
    await using screen = await render(<ComputeView environmentId={envId} />);

    await expect.element(screen.getByText("slurm · taisp").first()).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Add backend" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Edit / })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Remove / })).not.toBeInTheDocument();
  });

  it("shows inline validation errors, kind-specific sandbox fields, and fits mobile widths without horizontal overflow", async () => {
    await page.viewport(375, 667);
    setupCompute({ backendConfigs: [] });
    const envId = EnvironmentId.make("env-mobile");

    await using screen = await render(<ComputeView environmentId={envId} />);

    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add compute backend" }));
    const dialog = page.getByRole("dialog");

    await expect
      .element(
        dialog.getByText("Absolute path outside the project directory where jobs stage files."),
      )
      .toBeInTheDocument();
    await expect
      .element(
        dialog.getByText("Runs directly on the host without a container when no image is set."),
      )
      .toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: "Add backend" }));
    await expect.element(dialog.getByText("Enter a backend ID.")).toBeInTheDocument();
    await expect.element(dialog.getByText("Enter a display label.")).toBeInTheDocument();
    await expect
      .element(dialog.getByLabelText("Backend ID"))
      .toHaveAttribute("aria-invalid", "true");

    await userEvent.click(dialog.getByRole("radio", { name: /Kubernetes/ }));
    await expect
      .element(dialog.getByRole("switch", { name: "Network isolation is configured" }))
      .toBeInTheDocument();
    await expect
      .element(
        dialog.getByText("Enable only after egress isolation is configured on this cluster."),
      )
      .toBeInTheDocument();

    await userEvent.click(dialog.getByRole("radio", { name: /Local/ }));
    await userEvent.click(dialog.getByLabelText("Container runtime"));
    await userEvent.click(page.getByRole("option", { name: "Docker" }));
    await userEvent.type(dialog.getByLabelText("Allowed container networks"), "bridge, lab-net");
    await userEvent.click(dialog.getByLabelText("Job network"));
    await userEvent.click(page.getByRole("option", { name: "lab-net" }));

    const dialogEl = dialog.element();
    expect(dialogEl.scrollWidth).toBeLessThanOrEqual(dialogEl.clientWidth + 1);
  });
});
