import type { ElementType } from "react";
import type { Kit } from "../../systems/kit";
import { useTheme } from "../../theme/store";

/**
 * One component with two possible bodies: ours, or the one the theme brings (see src/systems/kit.tsx).
 * Screens import the result and never know which is drawn.
 */
export function themed<C>(name: keyof Kit, Ours: C): C {
  function Themed(props: Record<string, unknown>) {
    const kit = useTheme().kit;
    const Body = (kit?.[name] ?? Ours) as ElementType;
    return <Body {...props} />;
  }
  Themed.displayName = String(name);
  return Themed as C;
}
