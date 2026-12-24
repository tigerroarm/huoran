import * as React from "react"

import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-18 w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14.5px] leading-[1.65] transition-[color,border-color,box-shadow] duration-150 outline-none placeholder:text-[var(--text-muted)] focus-visible:border-ring/70 focus-visible:ring-[3px] focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
