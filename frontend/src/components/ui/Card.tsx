import type { ComponentPropsWithoutRef, ElementType, Ref } from "react";
import { useTheme } from "../../theme/store";
import { cx } from "./cx";

export interface CardProps extends Omit<ComponentPropsWithoutRef<"div">, "onSubmit"> {
  /** The element, so a list stays a list and a form stays a form. */
  as?: "div" | "section" | "form" | "ul" | "aside" | "header" | "article" | "details" | "li";
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
  noValidate?: boolean;
  open?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/* Classes that place the card on the page. The rest arrange what is inside it. */
const PLACE =
  /^!?-?(m[trblxy]?-|w-|max-w-|min-w-|h-|col-|row-|order-|self-|justify-self-|flex-1$|flex-none$|shrink|grow|basis-|sticky$|relative$|absolute$|fixed$|top-|left-|right-|bottom-|z-|hidden$|block$|animate-|cursor-|motion-|border-|ring-|bg-|hover:|focus|scroll-m)/;
const PAD = /^p[xytrbl]?-/;

function split(className = "") {
  const outer: string[] = [];
  const inner: string[] = [];
  const pad: string[] = [];
  for (const name of className.split(/\s+/).filter(Boolean)) {
    const plain = name.replace(/^(sm|md|lg|xl|2xl|print):/, "");
    if (PLACE.test(plain)) outer.push(name);
    else (PAD.test(plain) ? pad : inner).push(name);
  }
  return { outer, inner, pad };
}

/**
 * A sheet on the page. It is two boxes: an edge, and the surface its contents sit on, because some
 * themes show both (Glaze's grey shell around a white panel). Pass classes as if it were one box;
 * those that place the card go to the edge and those that arrange its contents go to the surface.
 */
export function Card({ as = "div", className, children, ref, ...rest }: CardProps) {
  const kit = useTheme().kit;
  const Tag = as as ElementType;
  const { outer, inner, pad } = split(className);
  // A list keeps its items as direct children, and details its summary, so those are one box.
  if (as === "ul" || as === "details") {
    return (
      <Tag ref={ref} className={cx(kit ? kit.card.outer : "cv-card", kit?.card.inner, className)} {...rest}>
        {children}
      </Tag>
    );
  }
  // The surface is what scrolls in a card with a wide table, so it takes the keyboard focus and name.
  const scrolls = inner.some((name) => /(^|:)!?overflow-(x-|y-)?auto$/.test(name));
  const { tabIndex, "aria-label": label, ...edge } = rest;
  const focus = { tabIndex, "aria-label": label };
  return (
    <Tag ref={ref} data-card="" className={cx("flex flex-col", kit ? kit.card.outer : "cv-card", outer)} {...edge} {...(!scrolls && focus)}>
      <div
        className={cx("min-w-0 flex-1 rounded-[inherit]", kit?.card.inner, inner, pad.length > 0 && (kit ? kit.card.pad : pad))}
        {...(scrolls && focus)}
      >
        {children}
      </div>
    </Tag>
  );
}
