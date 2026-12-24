import { LoaderCircle } from "./icons";
import { cx } from "./cx";

/** A small turning circle beside words that say what is happening. Under reduced motion it stays still. */
export function Spinner({ className }: { className?: string }) {
  return (
    <LoaderCircle
      className={cx("size-3.5 shrink-0 animate-spin motion-reduce:animate-none", className)}
      aria-hidden
    />
  );
}
