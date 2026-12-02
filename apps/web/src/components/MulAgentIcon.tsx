import type { ComponentProps } from "react";

import iconUrl from "../../../../assets/icon.svg";

export function MulAgentIcon(props: ComponentProps<"img">) {
  return <img {...props} src={iconUrl} alt="" />;
}
