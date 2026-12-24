import React from "react";
import { Switch } from "../ui";

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
}

/**
 * Accessible switch control replacing awkward text state buttons. Kept for its props; it draws the
 * design system's Switch (components/ui), which sits on Base UI's Switch.
 */
export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  label,
  ariaLabel,
}) => {
  return (
    <Switch
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      label={label}
      aria-label={ariaLabel || label}
    />
  );
};
