import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_HOSTED_APP_LINKS_ENABLED: process.env.T3CODE_HOSTED_APP_LINKS_ENABLED,
    T3CODE_HOSTED_APP_URL: process.env.T3CODE_HOSTED_APP_URL,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it("ships without hosted app links or automatic updates", async () => {
  const config = await loadConfig(undefined);
  expect(config.ios?.associatedDomains).toEqual([]);
  expect(config.android?.intentFilters).toEqual([]);
  expect(config.updates?.enabled).toBe(false);
});

it.each([
  [undefined, "dev.mulagent.mobile"],
  ["development", "dev.mulagent.mobile.dev"],
  ["preview", "dev.mulagent.mobile.preview"],
  ["production", "dev.mulagent.mobile"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  vi.stubEnv("T3CODE_HOSTED_APP_LINKS_ENABLED", "1");
  vi.stubEnv("T3CODE_HOSTED_APP_URL", "https://mulagent.example");
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  const suffix = value === "development" ? "-dev" : value === "preview" ? "-preview" : "";
  expect(config.scheme).toBe("mulagent" + suffix);
  const host = "mulagent.example";
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(config.extra?.hostedAppUrl).toBe(`https://${host}`);
});
