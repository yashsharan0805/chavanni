import React from "react";
import { Callout, IconButton } from "../ui";
import { X } from "../ui/icons";

/**
 * What an action did. It is first on its page but sticks below the top bar, so it can also be seen
 * after pressing a button far down the page.
 */
export const ResultMessage: React.FC<{
  tone: "success" | "error";
  onDismiss: () => void;
  children: React.ReactNode;
}> = ({ tone, onDismiss, children }) => (
  <Callout
    tone={tone}
    role={tone === "error" ? "alert" : "status"}
    className="cv-below-top-bar"
    action={
      <IconButton label="Dismiss message" size="sm" onClick={onDismiss}>
        <X />
      </IconButton>
    }
  >
    <span className="break-words">{children}</span>
  </Callout>
);
