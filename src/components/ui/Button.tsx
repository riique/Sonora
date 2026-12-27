import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "quiet" | "danger";

export function Button({
  children,
  variant = "secondary",
  className = "",
  type = "button",
  ...props
}: { children: ReactNode; variant?: Variant } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={`btn ${variant === "secondary" ? "" : `btn-${variant}`} ${className}`} {...props}>
      {children}
    </button>
  );
}
