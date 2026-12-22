import type { ComponentProps } from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { clsx } from "clsx"
import { twMerge } from "tailwind-merge"

// shadcn/ui 的可组合按钮约定，尺寸跟随工作区的紧凑模式和字体。
const variants = cva("ide-button inline-flex items-center whitespace-nowrap disabled:cursor-default", {
  variants: { variant: { default: "", primary: "primary", link: "bare", selected: "picked" } },
  defaultVariants: { variant: "default" }
})
export function Button({
  className,
  variant,
  type = "button",
  ...props
}: ComponentProps<"button"> & VariantProps<typeof variants>) {
  return (
    <button
      data-slot="button"
      type={type}
      className={twMerge(clsx(variants({ variant }), className))}
      {...props}
    />
  )
}
