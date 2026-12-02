const DEFAULT_LEGAL_URL = "https://github.com/KNN-07/mulagent/blob/main/docs/user/telemetry.md";

function resolveMarketingSiteUrl(override: string | undefined): URL | null {
  try {
    const url = new URL(override?.trim() ?? "");
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  } catch {
    return null;
  }
}

const MARKETING_SITE_URL = resolveMarketingSiteUrl(process.env.EXPO_PUBLIC_MARKETING_SITE_URL);

export const LEGAL_URL = MARKETING_SITE_URL
  ? new URL("legal", MARKETING_SITE_URL).href
  : DEFAULT_LEGAL_URL;

const ALLOWED_LEGAL_DOCUMENT_URLS = MARKETING_SITE_URL
  ? ["legal", "privacy-policy", "terms-of-service", "security-policy"].map(
      (path) => new URL(path, MARKETING_SITE_URL).href,
    )
  : [LEGAL_URL];

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
