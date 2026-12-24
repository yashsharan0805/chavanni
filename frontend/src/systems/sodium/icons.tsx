import type { ComponentType } from "react";
import * as lucide from "../../components/ui/lucide";
import { Icon, squared, type SodiumIcon } from "./icon";

const at = (icon: SodiumIcon, name: string): ComponentType<{ className?: string }> => {
  const Square = squared(icon, name);
  return function Glyph({ className }) {
    return <Icon icon={Square} className={className} />;
  };
};

/** Lucide with Sodium's square ends and joins, at 16px. */
export const icons = Object.fromEntries(
  Object.entries(lucide).map(([name, icon]) => [name, at(icon, name)]),
);
