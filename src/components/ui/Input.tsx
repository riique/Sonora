import type { InputHTMLAttributes, SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input autoComplete="off" {...props} className={"field " + className} />;
}

/** Native select with a themed chevron; keeps platform keyboard behaviour. */
export function Select({ className = "", children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={"relative inline-flex w-60 " + className}>
      <select {...props} className="field">{children}</select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-[9px] h-3.5 w-3.5 text-muted" aria-hidden />
    </span>
  );
}
