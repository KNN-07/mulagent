import type { CloudProvider } from "@t3tools/contracts/research";
import * as NodeURL from "node:url";

declare const __MULAGENT_CLOUD_PY__: string;
export function cloudCommand(action: string, directory: string, provider?: CloudProvider) {
  const args = provider ? [provider, action, directory] : [action, directory];
  return typeof __MULAGENT_CLOUD_PY__ === "undefined"
    ? [NodeURL.fileURLToPath(new URL("./cloud.py", import.meta.url)), ...args]
    : ["-c", __MULAGENT_CLOUD_PY__, ...args];
}
