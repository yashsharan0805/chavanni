import React from "react";
import { Callout } from "../ui";

export const InboxErrorBanner: React.FC<{ error: string | null }> = ({ error }) =>
  error ? <Callout tone="error">{error}</Callout> : null;
