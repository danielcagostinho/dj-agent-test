import { ChevronDown } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

/** A native <select> with our own chevron and room for it, so the text never
    runs into the arrow. `size="sm"` matches a small Button's height. */
export const Select = React.forwardRef<
  HTMLSelectElement,
  Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
    size?: "default" | "sm";
  }
>(({ className, children, size = "default", ...props }, ref) => (
  <div className={cn("relative inline-flex", className)}>
    <select
      ref={ref}
      className={cn(
        "w-full cursor-pointer appearance-none rounded-md border border-input bg-background pl-3 pr-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        size === "sm" ? "h-8 text-xs" : "h-9 text-sm",
      )}
      {...props}
    >
      {children}
    </select>
    <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
  </div>
));
Select.displayName = "Select";
