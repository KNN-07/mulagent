import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BackendId,
  type BackendConfig,
  type BackendDescription,
  type BackendSetup,
  type BackendTestResult,
  type CloudAccount,
  type CloudConnection,
  type CloudProvider,
  type ColabSignIn,
  type ResearchHostDiscovery,
} from "@t3tools/contracts/research";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../test/render";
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
  getCloudAccount: ReturnType<
    typeof vi.fn<(provider: CloudProvider, envId?: EnvironmentId) => Promise<CloudAccount>>
  >;
  connectCloudProvider: ReturnType<
    typeof vi.fn<(input: CloudConnection, envId?: EnvironmentId) => Promise<CloudAccount>>
  >;
  disconnectCloudProvider: ReturnType<
    typeof vi.fn<(provider: CloudProvider, envId?: EnvironmentId) => Promise<void>>
  >;
  startColabSignIn: ReturnType<typeof vi.fn<(envId?: EnvironmentId) => Promise<ColabSignIn>>>;
  listSshHosts: ReturnType<typeof vi.fn<(envId?: EnvironmentId) => Promise<ResearchHostDiscovery>>>;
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
  getCloudAccount: vi.fn(),
  connectCloudProvider: vi.fn(),
  disconnectCloudProvider: vi.fn(),
  startColabSignIn: vi.fn(),
  listSshHosts: vi.fn(),
};

vi.mock("./researchStore", () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  getResearchClient: () => ({
    saveBackend: mockState.saveBackend,
    removeBackend: mockState.removeBackend,
    testBackend: mockState.testBackend,
    reloadBackends: mockState.reloadBackends,
    listSshHosts: mockState.listSshHosts,
  }),
  getResearchCloudAccounts: (environmentId: EnvironmentId) => ({
    getCloudAccount: (provider: CloudProvider) =>
      mockState.getCloudAccount(provider, environmentId),
    connectCloudProvider: (input: CloudConnection) =>
      mockState.connectCloudProvider(input, environmentId),
    disconnectCloudProvider: (provider: CloudProvider) =>
      mockState.disconnectCloudProvider(provider, environmentId),
    startColabSignIn: () => mockState.startColabSignIn(environmentId),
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
  readonly discovery?: ResearchHostDiscovery;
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
  mockState.getCloudAccount = vi.fn((provider: CloudProvider, envId?: EnvironmentId) =>
    client.getCloudAccount(provider, envId),
  );
  mockState.connectCloudProvider = vi.fn((input: CloudConnection, envId?: EnvironmentId) =>
    client.connectCloudProvider(input, envId),
  );
  mockState.disconnectCloudProvider = vi.fn((provider: CloudProvider, envId?: EnvironmentId) =>
    client.disconnectCloudProvider(provider, envId),
  );
  mockState.startColabSignIn = vi.fn(() => client.startColabSignIn());
  mockState.listSshHosts = vi.fn((envId?: EnvironmentId) =>
    options?.discovery ? Promise.resolve(options.discovery) : client.listSshHosts(envId),
  );
  return client;
}

const GPU_WORKSTATION: ResearchHostDiscovery = {
  sshHosts: [],
  localProbe: {
    gpusDetected: 2,
    accelerator: "NVIDIA RTX 4090",
    dockerAvailable: true,
    podmanAvailable: false,
    defaultWorkRoot: "/var/tmp/mulagent-jobs",
  },
};

const setupDialog = () => page.getByRole("dialog");
const next = () => userEvent.click(setupDialog().getByRole("button", { name: "Next" }));

/** Opens the guided setup on its second step, with the given kind of compute chosen. */
async function configureNew(screen: Screen, card: RegExp) {
  await userEvent.click(screen.getByRole("button", { name: "Add compute" }).first());
  await userEvent.click(setupDialog().getByRole("radio", { name: card }));
  await next();
}

describe("ComputeView setup workflows", () => {
  it("adds this machine in three steps, starting from the hardware the server detected", async () => {
    setupCompute({ discovery: GPU_WORKSTATION });
    const envId = EnvironmentId.make("env-local");

    await using screen = await render(<ComputeView environmentId={envId} />);
    await userEvent.click(screen.getByRole("button", { name: "Add compute" }).first());
    const dialog = setupDialog();

    for (const card of [/^This machine/, /^Remote GPU server/, /^Cluster queue/, /^Ephemeral/]) {
      await expect.element(dialog.getByRole("radio", { name: card })).toBeInTheDocument();
    }
    await expect.element(dialog.getByRole("radio", { name: /2 GPUs/ })).toBeChecked();
    await expect.element(dialog.getByText("Docker installed")).toBeInTheDocument();
    await expect
      .element(
        dialog.getByRole("link", { name: "Install MulAgent there and connect it as a host" }),
      )
      .toHaveAttribute("href", "/settings/connections");

    await next();
    await expect.element(dialog.getByLabelText("Display label")).toHaveFocus();
    await expect.element(dialog.getByLabelText("Total GPUs")).toHaveValue(2);
    await expect.element(dialog.getByLabelText("Accelerator")).toHaveValue("NVIDIA RTX 4090");
    await expect.element(dialog.getByText("Filled in below")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Backend ID")).not.toBeInTheDocument();

    await userEvent.type(dialog.getByLabelText("Display label"), "Local Workstation");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await expect
      .element(dialog.getByLabelText("Workspace root"))
      .toHaveValue("/var/tmp/mulagent-jobs");
    await userEvent.click(dialog.getByRole("switch", { name: "Preemptible capacity" }));
    await userEvent.type(dialog.getByLabelText("Retries after preemption"), "3");

    await next();
    await expect
      .element(dialog.getByRole("heading", { name: "Local Workstation" }))
      .toBeInTheDocument();
    await expect.element(dialog.getByText("2 × NVIDIA RTX 4090")).toBeInTheDocument();
    expect(mockState.testBackend).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Verify & save" }));

    await expect.element(screen.getByText("Local Workstation").first()).toBeInTheDocument();
    expect(mockState.testBackend).toHaveBeenCalledTimes(1);
    expect(mockState.saveBackend).toHaveBeenCalledTimes(1);
    expect(mockState.saveBackend.mock.calls[0]![0]).toMatchObject({
      description: { id: "local-workstation", kind: "local", gpusTotal: 2, healthy: true },
      workRoot: "/var/tmp/mulagent-jobs",
      maxConcurrent: 2,
      containerRuntime: "docker",
      allowBare: true,
      preemptionRetries: 3,
    });
  });

  it("adds an SSH server from a saved alias or a port-mapped gateway, and edits its gateway in place", async () => {
    setupCompute({
      discovery: {
        ...GPU_WORKSTATION,
        sshHosts: [
          {
            alias: "gpu-vpn",
            hostname: "127.0.0.1",
            user: "alice",
            port: 2201,
            hasProxyJump: true,
          },
          { alias: "lab-box", hasProxyJump: false },
        ],
      },
    });
    const envId = EnvironmentId.make("env-ssh");
    await using screen = await render(<ComputeView environmentId={envId} />);

    // This machine's hardware must not follow the switch to a remote server.
    await userEvent.click(screen.getByRole("button", { name: "Add compute" }).first());
    const dialog = setupDialog();
    await expect.element(dialog.getByText("Docker installed")).toBeInTheDocument();
    await next();
    await expect.element(dialog.getByLabelText("Total GPUs")).toHaveValue(2);
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect.element(dialog.getByRole("radio", { name: /^This machine/ })).toHaveFocus();
    await userEvent.click(dialog.getByRole("radio", { name: /^Remote GPU server/ }));
    await next();
    await expect.element(dialog.getByLabelText("Total GPUs")).toHaveValue(1);
    await expect.element(dialog.getByLabelText("Accelerator")).toHaveValue("");

    // A typed gateway: an invalid port reopens the group and takes focus.
    await userEvent.click(dialog.getByRole("button", { name: "Gateway, port & jump host" }));
    await userEvent.type(dialog.getByLabelText("SSH port"), "70000");
    await userEvent.type(dialog.getByLabelText("SSH host", { exact: true }), "alice@127.0.0.1");
    await userEvent.type(dialog.getByLabelText("Display label"), "Campus GPU");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await userEvent.click(dialog.getByRole("button", { name: "Gateway, port & jump host" }));
    await next();
    await expect.element(dialog.getByText("Enter a port from 1 to 65535.")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("SSH port")).toHaveFocus();

    // Picking an alias drops the overrides, because the SSH config supplies them.
    const alias = dialog.getByRole("button", { name: /^gpu-vpn/ });
    await expect.element(alias.getByText("alice@127.0.0.1:2201")).toBeInTheDocument();
    await userEvent.click(alias);
    await expect.element(alias).toHaveAttribute("aria-pressed", "true");
    await expect.element(dialog.getByLabelText("SSH host", { exact: true })).toHaveValue("gpu-vpn");
    await expect.element(dialog.getByLabelText("SSH port")).toHaveValue("");

    const host = dialog.getByLabelText("SSH host", { exact: true });
    await userEvent.clear(host);
    await userEvent.type(host, "alice@127.0.0.1");
    await userEvent.type(dialog.getByLabelText("SSH port"), "2201");
    await userEvent.type(dialog.getByLabelText("Host key alias"), "192.0.2.20");
    await userEvent.type(dialog.getByLabelText("Jump host"), "alice@bastion.edu");
    await next();
    await expect.element(dialog.getByText("alice@127.0.0.1:2201")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Test connection" }));
    await expect.element(dialog.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Save", exact: true }));

    const gateway = {
      host: "alice@127.0.0.1",
      sshPort: 2201,
      sshHostKeyAlias: "192.0.2.20",
      sshJumpHost: "alice@bastion.edu",
    };
    const edit = screen.getByRole("button", { name: "Edit Campus GPU" });
    await expect.element(edit).toBeInTheDocument();
    expect(mockState.testBackend).toHaveBeenCalledTimes(1);
    expect(mockState.saveBackend.mock.calls[0]![0]).toMatchObject(gateway);
    const card = screen.getByRole("button", { name: /Campus GPU.*alice@127\.0\.0\.1:2201/ });
    await expect.element(card.getByText("Compute-only SSH")).toBeInTheDocument();
    await expect.element(card.getByText("via alice@bastion.edu")).toBeInTheDocument();

    // Editing goes straight to the settings, with the gateway open and nothing lost on save.
    await userEvent.click(edit);
    await expect
      .element(dialog.getByRole("list", { name: "Setup progress" }))
      .not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("SSH port")).toHaveValue("2201");
    await userEvent.fill(dialog.getByLabelText("SSH port"), "2202");
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mockState.saveBackend.mock.calls[1]![0]).toMatchObject({ ...gateway, sshPort: 2202 });
    expect(mockState.testBackend).toHaveBeenCalledTimes(1);
  });

  it("checks a cloud account only once it is opened, and never keeps a stale connected badge", async () => {
    setupCompute();
    const envId = EnvironmentId.make("env-accounts");
    await using screen = await render(<ComputeView environmentId={envId} />);

    await expect
      .element(screen.getByRole("link", { name: "Connect another host" }))
      .toHaveAttribute("href", "/settings/connections");
    const runpod = screen.getByRole("button", { name: /^RunPod/ });
    await expect.element(runpod.getByText("Check status")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect.element(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(mockState.getCloudAccount).not.toHaveBeenCalled();

    await userEvent.click(runpod);
    await expect.element(runpod.getByText("Not connected")).toBeInTheDocument();
    expect(mockState.getCloudAccount.mock.calls).toEqual([["runpod", envId]]);
    await userEvent.type(screen.getByLabelText("RunPod API key"), "rpa_page");
    await userEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
    await expect.element(runpod.getByText("$25.00")).toBeInTheDocument();
    await expect.element(screen.getByText("Available GPUs")).not.toBeInTheDocument();
    expect(mockState.getCloudAccount).toHaveBeenCalledTimes(1);

    mockState.getCloudAccount.mockRejectedValueOnce(new Error("Cloud provider denied access"));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }).first());
    await expect.element(runpod.getByText("Could not check")).toBeInTheDocument();
    await expect.element(screen.getByText("Cloud provider denied access")).toBeInTheDocument();
    await expect.element(screen.getByText("Connected", { exact: true })).not.toBeInTheDocument();
    expect(mockState.getCloudAccount).toHaveBeenCalledTimes(2);

    // An account connected from the setup dialog reaches the panel that is still open behind it.
    await configureNew(screen, /^Ephemeral cloud sandbox/);
    const dialog = setupDialog();
    await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await expect.element(dialog.getByLabelText("RunPod API key")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(runpod.getByText("Not connected")).toBeInTheDocument();

    // Closing the panel before a disconnect finishes must not leave the old status behind.
    await userEvent.type(screen.getByLabelText("RunPod API key"), "rpa_page");
    await userEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
    await expect.element(runpod.getByText("Connected")).toBeInTheDocument();
    const disconnect = Promise.withResolvers<void>();
    mockState.disconnectCloudProvider.mockReturnValueOnce(disconnect.promise);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await userEvent.click(runpod);
    await act(() => disconnect.resolve());
    await expect.element(runpod.getByText("Check status")).toBeInTheDocument();
  });

  it("hides cloud accounts from people who can read the setup but not manage the environment", async () => {
    setupCompute({ backendConfigs: createSeedBackendConfigs(), canManage: false });
    await using screen = await render(
      <ComputeView environmentId={EnvironmentId.make("env-read-setup")} />,
    );
    await expect.element(screen.getByText("slurm · taisp").first()).toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Cloud accounts" }))
      .not.toBeInTheDocument();
    expect(mockState.getCloudAccount).not.toHaveBeenCalled();
  });

  it("keeps an existing backend's hardware when its type changes back and forth", async () => {
    const laptop = createSeedBackendConfigs().find((c) => c.description.kind === "local")!;
    const existing: BackendConfig = {
      ...laptop,
      defaultImage: "train:v1",
      description: { ...laptop.description, gpusTotal: 1, accelerator: "NVIDIA RTX 4090" },
    };
    setupCompute({ backendConfigs: [existing], discovery: GPU_WORKSTATION });
    await using screen = await render(
      <ComputeView environmentId={EnvironmentId.make("env-retype")} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit local · laptop" }));
    const dialog = setupDialog();
    await expect
      .element(dialog.getByRole("button", { name: "Use detected values" }))
      .toBeInTheDocument();
    for (const type of ["Remote GPU server", "This machine"]) {
      await userEvent.click(dialog.getByLabelText("Backend type"));
      await userEvent.click(page.getByRole("option", { name: type }));
      await expect.element(dialog.getByLabelText("Total GPUs")).toHaveValue(1);
    }
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mockState.saveBackend.mock.calls[0]![0]).toEqual(existing);
  });

  it("does not let a late hardware check replace an explicit zero, and leaves review when the ID is taken", async () => {
    setupCompute();
    const discovery = Promise.withResolvers<ResearchHostDiscovery>();
    mockState.listSshHosts = vi.fn(() => discovery.promise);
    await using screen = await render(
      <ComputeView environmentId={EnvironmentId.make("env-late")} />,
    );
    await configureNew(screen, /^This machine/);
    const dialog = setupDialog();
    const gpus = dialog.getByLabelText("Total GPUs");
    await userEvent.fill(gpus, "4");
    await userEvent.fill(gpus, "0");
    discovery.resolve(GPU_WORKSTATION);
    await expect
      .element(dialog.getByRole("button", { name: "Use detected values" }))
      .toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await next();
    await expect.element(gpus).toHaveValue(0);

    await userEvent.type(dialog.getByLabelText("Display label"), "Shared box");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await userEvent.type(dialog.getByLabelText("Backend ID"), "shared");
    await next();
    await expect.element(dialog.getByRole("button", { name: "Verify & save" })).toBeInTheDocument();

    const [laptop] = createSeedBackendConfigs();
    mockState.backends = [{ ...laptop!.description, id: BackendId.make("shared") }];
    await act(() => notifyMockStore());
    await expect.element(dialog.getByLabelText("Backend ID")).toBeInTheDocument();
    await expect.element(dialog.getByRole("button", { name: "Next" })).toBeInTheDocument();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Another backend already uses this ID.");
  });

  it("drops an open setup and its late answers when the environment changes", async () => {
    setupCompute();
    using openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    await using screen = await render(<ComputeView environmentId={EnvironmentId.make("env-a")} />);

    const signIn = Promise.withResolvers<ColabSignIn>();
    mockState.startColabSignIn = vi.fn(() => signIn.promise);
    await userEvent.click(screen.getByRole("button", { name: /^Colab/ }));
    await userEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

    await configureNew(screen, /^This machine/);
    const dialog = setupDialog();
    await userEvent.type(dialog.getByLabelText("Display label"), "Box A");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await next();
    const test = Promise.withResolvers<BackendTestResult>();
    mockState.testBackend = vi.fn(() => test.promise);
    await userEvent.click(dialog.getByRole("button", { name: "Verify & save" }));
    await expect.element(dialog.getByRole("button", { name: "Testing…" }).first()).toBeDisabled();

    await screen.rerender(<ComputeView environmentId={EnvironmentId.make("env-b")} />);
    await expect.element(dialog).not.toBeInTheDocument();
    await act(async () => {
      signIn.resolve({ flowId: "late", verificationUrl: "https://example.invalid/late" });
      test.resolve({ healthy: true, checks: [] });
      await Promise.all([signIn.promise, test.promise]);
    });
    expect(openSpy).not.toHaveBeenCalled();
    expect(mockState.saveBackend).not.toHaveBeenCalled();
  });

  it("switches cluster schedulers (Slurm, PBS, Kubernetes) with scheduler-specific fields and edits existing backends without the wizard", async () => {
    setupCompute({ backendConfigs: createSeedBackendConfigs() });
    const envId = EnvironmentId.make("env-queue");

    await using screen = await render(<ComputeView environmentId={envId} />);

    await configureNew(screen, /^Cluster queue/);
    const dialog = setupDialog();
    // Slurm is default: shows Partition/Account/QoS and optional SSH host, no Kubernetes PVC.
    await expect.element(dialog.getByLabelText("Partition")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Account")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("QoS")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("SSH host (optional)")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Workspace PVC claim")).not.toBeInTheDocument();

    // Switch to PBS: hides Slurm partition/account/QoS and Kubernetes fields, keeps optional SSH host & container runtime.
    await userEvent.click(dialog.getByRole("button", { name: "PBS" }));
    await expect.element(dialog.getByLabelText("SSH host (optional)")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await expect.element(dialog.getByLabelText("Container runtime")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Partition")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Workspace PVC claim")).not.toBeInTheDocument();

    // Switch to Kubernetes: shows Namespace, PVC claim, and Network isolation; hides SSH host & container runtime.
    await userEvent.click(dialog.getByRole("button", { name: "Kubernetes" }));
    await expect.element(dialog.getByLabelText("Namespace")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Workspace PVC claim")).toBeInTheDocument();
    await expect
      .element(dialog.getByRole("switch", { name: "Network isolation is configured" }))
      .toBeInTheDocument();
    await expect.element(dialog.getByLabelText("SSH host (optional)")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Container runtime")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Partition")).not.toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

    await userEvent.click(screen.getByRole("button", { name: "Edit slurm · taisp" }));
    const slurmDialog = page.getByRole("dialog");
    await expect
      .element(slurmDialog.getByLabelText("Backend type"))
      .toHaveTextContent("Cluster queue");
    await expect.element(slurmDialog.getByLabelText("Partition")).toHaveValue("gpu-h100");
    await userEvent.click(slurmDialog.getByRole("button", { name: "Cancel" }));

    await userEvent.click(screen.getByRole("button", { name: "Edit cloud · modal" }));
    const modalDialog = page.getByRole("dialog");
    await expect.element(modalDialog.getByText("Modal account")).toBeInTheDocument();
  });

  it("supports cloud sign-in, GPU selection, auto-filled fields, and disconnect", async () => {
    setupCompute({ backendConfigs: [] });
    const envId = EnvironmentId.make("env-cloud");
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    try {
      await using screen = await render(<ComputeView environmentId={envId} />);
      await configureNew(screen, /^Ephemeral cloud sandbox/);
      const dialog = setupDialog();

      // RunPod is selected first; host and workRoot are hidden from the primary form.
      await expect.element(dialog.getByText("RunPod account")).toBeInTheDocument();
      expect(mockState.getCloudAccount).toHaveBeenCalledWith("runpod", envId);
      await expect.element(dialog.getByLabelText("SSH host")).not.toBeInTheDocument();
      await expect.element(dialog.getByLabelText("Workspace root")).not.toBeInTheDocument();

      // Connect RunPod with password-style API key.
      const apiKeyInput = dialog.getByLabelText("RunPod API key");
      await expect.element(apiKeyInput).toHaveAttribute("type", "password");
      await userEvent.type(apiKeyInput, "rpa_secret_123");
      await userEvent.click(dialog.getByRole("button", { name: "Connect" }));

      expect(mockState.connectCloudProvider).toHaveBeenCalledWith(
        { provider: "runpod", credentials: { apiKey: "rpa_secret_123" } },
        envId,
      );
      await expect.element(dialog.getByText("Connected")).toBeInTheDocument();
      await expect.element(dialog.getByText("$25.00")).toBeInTheDocument();

      // Pick L4 GPU from RunPod list -> fills accelerator, gpuMemGb, usdPerGpuHour.
      await userEvent.click(dialog.getByRole("button", { name: /L4/ }));
      await expect.element(dialog.getByText("Selected")).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
      await expect.element(dialog.getByLabelText("Accelerator")).toHaveValue("L4");
      await expect.element(dialog.getByLabelText("GPU memory (GB)")).toHaveValue(24);
      await expect.element(dialog.getByLabelText("USD / GPU-hour")).toHaveValue(0.74);
      await expect
        .element(dialog.getByLabelText("Workspace root"))
        .toHaveValue("/var/tmp/mulagent-jobs");

      // Disconnect RunPod returns to sign-in view with empty key input.
      await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
      expect(mockState.disconnectCloudProvider).toHaveBeenCalledWith("runpod", envId);
      await expect.element(dialog.getByLabelText("RunPod API key")).toHaveValue("");

      // Switch to Modal: sign in with token ID + secret, inspect unavailable-balance note & GPU price table.
      await userEvent.click(dialog.getByRole("button", { name: "Modal" }));
      await expect.element(dialog.getByText("Modal account")).toBeInTheDocument();
      await userEvent.type(dialog.getByLabelText("Modal token ID"), "ak-test");
      await userEvent.type(dialog.getByLabelText("Modal token secret"), "as-secret");
      await userEvent.click(dialog.getByRole("button", { name: "Connect" }));

      expect(mockState.connectCloudProvider).toHaveBeenCalledWith(
        { provider: "modal", credentials: { tokenId: "ak-test", tokenSecret: "as-secret" } },
        envId,
      );
      await expect
        .element(dialog.getByText("Modal does not expose a credit balance."))
        .toBeInTheDocument();
      await expect.element(dialog.getByText("GPU prices")).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: /T4/ }));
      await expect.element(dialog.getByLabelText("Accelerator")).toHaveValue("T4");
      await expect.element(dialog.getByLabelText("GPU memory (GB)")).toHaveValue(16);
      await expect.element(dialog.getByLabelText("USD / GPU-hour")).toHaveValue(0.54);
      await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
      await expect.element(dialog.getByLabelText("Modal token ID")).toHaveValue("");
      await expect.element(dialog.getByLabelText("Modal token secret")).toHaveValue("");

      await userEvent.click(dialog.getByRole("button", { name: "Hugging Face Jobs" }));
      const token = dialog.getByLabelText("Hugging Face token");
      await expect.element(token).toHaveAttribute("type", "password");
      await userEvent.type(token, "hf_demo");
      await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
      expect(mockState.connectCloudProvider).toHaveBeenCalledWith(
        { provider: "hf", credentials: { apiKey: "hf_demo" } },
        envId,
      );
      await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
      await expect.element(token).toHaveValue("");

      // Switch to Colab: Sign in with Google, open new tab, submit code, pick GPU, and save.
      await userEvent.click(dialog.getByRole("button", { name: "Colab" }));
      await expect.element(dialog.getByText("Colab account")).toBeInTheDocument();
      await expect
        .element(
          dialog.getByText(
            "Colab runs use a disposable VM with open network access, recorded in the ledger.",
          ),
        )
        .toBeInTheDocument();

      await userEvent.click(dialog.getByRole("button", { name: "Sign in with Google" }));
      expect(mockState.startColabSignIn).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(
        "https://example.invalid/mock-colab",
        "_blank",
        "noopener,noreferrer",
      );

      await userEvent.type(dialog.getByLabelText("Google verification code"), "oauth-code-1");
      await userEvent.click(dialog.getByRole("button", { name: "Complete sign-in" }));
      expect(mockState.connectCloudProvider).toHaveBeenCalledWith(
        { provider: "colab", credentials: { flowId: "mock", code: "oauth-code-1" } },
        envId,
      );

      await expect.element(dialog.getByText("25 compute units")).toBeInTheDocument();
      await expect
        .element(
          dialog.getByText(
            "Per-GPU rates are not reported by Colab. Adjust the estimated hourly rate under Advanced if needed.",
          ),
        )
        .toBeInTheDocument();

      await userEvent.click(dialog.getByRole("button", { name: /T4/ }));
      await userEvent.type(dialog.getByLabelText("Backend ID"), "colab-t4");
      await userEvent.type(dialog.getByLabelText("Display label"), "Google Colab T4");
      await next();
      await expect.element(dialog.getByText("Provider VM")).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: "Verify & save" }));

      await expect.element(screen.getByText("Google Colab T4").first()).toBeInTheDocument();
      const savedColab = mockState.saveBackend.mock.calls[0]![0] as BackendConfig;
      expect(savedColab.description.kind).toBe("cloud");
      expect(savedColab.cloudProvider).toBe("colab");
      expect(savedColab.description.accelerator).toBe("T4");
      expect(savedColab.description.gpusTotal).toBe(1);
      expect(savedColab.defaultImage).toBeUndefined();
    } finally {
      openSpy.mockRestore();
    }
  });

  it("shows inline cloud sign-in errors and lets users retry expired Colab sign-in flows", async () => {
    setupCompute({ backendConfigs: [] });
    const envId = EnvironmentId.make("env-cloud-err");
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    try {
      await using screen = await render(<ComputeView environmentId={envId} />);
      await configureNew(screen, /^Ephemeral cloud sandbox/);
      const dialog = setupDialog();

      mockState.connectCloudProvider.mockRejectedValueOnce(
        new Error("Cloud provider denied access"),
      );
      await userEvent.type(dialog.getByLabelText("RunPod API key"), "bad-key");
      await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
      await expect.element(dialog.getByText("Cloud provider denied access")).toBeInTheDocument();

      await userEvent.click(dialog.getByRole("button", { name: "Colab" }));
      await userEvent.click(dialog.getByRole("button", { name: "Sign in with Google" }));
      mockState.connectCloudProvider.mockRejectedValueOnce(new Error("Colab sign-in expired"));
      await userEvent.type(dialog.getByLabelText("Google verification code"), "stale-code");
      await userEvent.click(dialog.getByRole("button", { name: "Complete sign-in" }));

      await expect.element(dialog.getByText("Colab sign-in expired")).toBeInTheDocument();
      await expect
        .element(dialog.getByRole("button", { name: "Retry sign-in" }))
        .toBeInTheDocument();

      await userEvent.click(dialog.getByRole("button", { name: "Retry sign-in" }));
      expect(mockState.startColabSignIn).toHaveBeenCalledTimes(2);
      await expect.element(dialog.getByLabelText("Google verification code")).toHaveValue("");
    } finally {
      openSpy.mockRestore();
    }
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

    await configureNew(screen, /^This machine/);
    const dialog = setupDialog();
    await userEvent.type(dialog.getByLabelText("Display label"), "Local Box");

    await next();
    await expect.element(dialog.getByLabelText("Default image")).toHaveFocus();
    await expect
      .element(dialog.getByText("Enter a container image, or allow jobs without a container."))
      .toBeInTheDocument();
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await next();
    await userEvent.click(dialog.getByRole("button", { name: "Verify & save" }));

    await expect
      .element(dialog.getByText("Permission denied creating /var/tmp/mulagent-jobs"))
      .toBeInTheDocument();
    await expect.element(dialog.getByText("Checks failed")).toBeInTheDocument();
    await expect.element(dialog.getByText("Not run")).toBeInTheDocument();
    await expect.element(dialog.getByText("3 / 4 GPUs free")).toBeInTheDocument();
    await expect.element(dialog.getByText("Queue depth: 1")).toBeInTheDocument();
    expect(mockState.saveBackend).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Verify & save" }));
    await expect
      .element(screen.getByRole("button", { name: "Edit Local Box" }))
      .toBeInTheDocument();
    expect(mockState.testBackend).toHaveBeenCalledTimes(2);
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
      .element(screen.getByRole("button", { name: "Add compute" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Edit / })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Remove / })).not.toBeInTheDocument();
    expect(mockState.getCloudAccount).not.toHaveBeenCalled();
  });

  it("shows inline validation errors, kind-specific sandbox fields, and fits mobile widths without horizontal overflow", async () => {
    await page.viewport(375, 667);
    setupCompute({ backendConfigs: [] });
    const envId = EnvironmentId.make("env-mobile");

    await using screen = await render(<ComputeView environmentId={envId} />);

    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );

    await configureNew(screen, /^This machine/);
    const dialog = setupDialog();
    await expect
      .element(
        dialog.getByText("Runs directly on the host without a container when no image is set."),
      )
      .toBeInTheDocument();

    await next();
    await expect.element(dialog.getByText("Enter a display label.")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Display label")).toHaveFocus();
    await expect.element(dialog.getByLabelText("Backend ID")).not.toBeInTheDocument();

    // A bad value under Advanced opens it, so the error is never hidden.
    await userEvent.type(dialog.getByLabelText("Display label"), "Box");
    await userEvent.click(dialog.getByRole("switch", { name: "Allow jobs without a container" }));
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await userEvent.fill(dialog.getByLabelText("Workspace root"), "relative");
    await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
    await next();
    await expect.element(dialog.getByLabelText("Workspace root")).toHaveFocus();

    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await userEvent.click(dialog.getByRole("radio", { name: /^Cluster queue/ }));
    await next();
    await userEvent.click(dialog.getByRole("button", { name: "Kubernetes" }));
    await expect
      .element(dialog.getByRole("switch", { name: "Network isolation is configured" }))
      .toBeInTheDocument();
    await expect
      .element(
        dialog.getByText("Enable only after egress isolation is configured on this cluster."),
      )
      .toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await userEvent.click(dialog.getByRole("radio", { name: /^Ephemeral cloud sandbox/ }));
    await next();
    await expect.element(dialog.getByText("RunPod account")).toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText("RunPod API key"), "rpa_mobile");
    await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
    await expect.element(dialog.getByText("$25.00")).toBeInTheDocument();
    expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth + 1);

    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await userEvent.click(dialog.getByRole("radio", { name: /^This machine/ }));
    await next();
    await userEvent.click(dialog.getByLabelText("Container runtime"));
    await userEvent.click(page.getByRole("option", { name: "Docker" }));
    await userEvent.type(dialog.getByLabelText("Allowed container networks"), "bridge, lab-net");
    await userEvent.click(dialog.getByLabelText("Job network"));
    await userEvent.click(page.getByRole("option", { name: "lab-net" }));

    const dialogEl = dialog.element();
    expect(dialogEl.scrollWidth).toBeLessThanOrEqual(dialogEl.clientWidth + 1);
  });
});
