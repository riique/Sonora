import { useEffect, useId, useRef, useState } from "react";

export type MenuAction = {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hidden?: boolean;
};

/**
 * Overflow menu behind a "Mais" button. Arrow keys move between items and
 * Escape returns focus to the button.
 */
export function Menu({ label, actions, variant = "", side = "bottom" }: { label: string; actions: MenuAction[]; variant?: "" | "btn-quiet"; side?: "top" | "bottom" }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const visible = actions.filter((action) => !action.hidden);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const close = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  if (!visible.length) return null;

  return (
    <div className="relative" ref={root}>
      <button
        ref={button}
        type="button"
        className={"btn " + variant}
        onClick={() => setOpen((current) => !current)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
      >
        Mais
      </button>
      {open && (
        <div
          id={id}
          className={"menu " + (side === "top" ? "bottom-[calc(100%+4px)]" : "top-[calc(100%+4px)]")}
          role="menu"
          onKeyDown={(event) => {
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              button.current?.focus();
            }
            if (event.key === "Tab") setOpen(false);
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }
          }}
        >
          {visible.map((action, index) => (
            <div key={action.label}>
              {action.danger && index > 0 && <div className="my-1 h-px bg-line" role="separator" />}
              <button
                type="button"
                role="menuitem"
                disabled={action.disabled}
                className={action.danger ? "danger" : undefined}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  action.onSelect();
                }}
              >
                {action.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
