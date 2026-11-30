import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isLegalDocumentUrl, LEGAL_URL } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts the configured privacy and telemetry document", () => {
    expect(isLegalDocumentUrl(LEGAL_URL)).toBe(true);
  });

  it.each(["https://example.com/legal", "javascript:alert(1)"])(
    "rejects a URL outside the legal-document allowlist: %s",
    (url) => {
      expect(isLegalDocumentUrl(url)).toBe(false);
    },
  );

  it("limits a configured site to its legal documents", async () => {
    vi.stubEnv("EXPO_PUBLIC_MARKETING_SITE_URL", "https://mulagent.example/handbook?from=app");
    vi.resetModules();
    const { LEGAL_URL, isLegalDocumentUrl } = await import("./legal-document-url");
    expect(LEGAL_URL).toBe("https://mulagent.example/handbook/legal");
    for (const path of ["legal", "privacy-policy", "terms-of-service", "security-policy"]) {
      expect(isLegalDocumentUrl(`https://mulagent.example/handbook/${path}/#details`)).toBe(true);
    }
    expect(isLegalDocumentUrl("https://mulagent.example/handbook/blog")).toBe(false);
    expect(isLegalDocumentUrl("https://other.example/handbook/legal")).toBe(false);
  });
});
