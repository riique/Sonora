import { Children, type CSSProperties, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** Short pages behind a text menu, shared by Insights and Ajustes. */
export function Pages<T extends string>({
  label,
  pages,
  current,
  onSelect,
  fill = false,
  note,
  children,
}: {
  label: string;
  pages: { key: T; label: string }[];
  current: T;
  onSelect: (key: T) => void;
  /** The page keeps the window height and scrolls inside, like the vocabulary list. */
  fill?: boolean;
  /** One quiet sentence under the menu. */
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="pages">
      <nav className="page-nav" aria-label={label}>
        {pages.map((page) => (
          <button key={page.key} type="button" aria-current={page.key === current ? "page" : undefined} onClick={() => onSelect(page.key)}>
            {page.label}
          </button>
        ))}
        {note && <p>{note}</p>}
      </nav>
      <div key={current} className={"page" + (fill ? " page--fill" : "")}>
        <div className="page-inner">{children}</div>
      </div>
    </div>
  );
}

/** A titled set of rows. Rows share the free height of the page. */
export function Group({ title, action, fixed = false, rows, children }: { title: string; action?: ReactNode; fixed?: boolean; rows?: number; children: ReactNode }) {
  const style = { "--rows": rows ?? Math.max(1, Children.toArray(children).length) } as CSSProperties;
  return (
    <section className={"group" + (fixed ? " group--fixed" : "")} style={style}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Label on the left, value or control on the right. */
export function Row({ title, description, htmlFor, open = false, children }: { title: ReactNode; description?: ReactNode; htmlFor?: string; open?: boolean; children?: ReactNode }) {
  return (
    <div className={"row" + (open ? " row--open" : "")}>
      <div>
        {htmlFor ? <label htmlFor={htmlFor} className="block">{title}</label> : <h3>{title}</h3>}
        {description && <p className="wrap-break-word text-muted">{description}</p>}
      </div>
      {children != null && children !== false && <div className="row-controls">{children}</div>}
    </div>
  );
}

export function Disclosure({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="disclosure" open={open}>
      <summary>{title}<ChevronDown aria-hidden /></summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

export function ErrorState({ children }: { children: ReactNode }) {
  return <div className="wrap-break-word text-red" role="alert">{children}</div>;
}

/** Segmented control for a small set of mutually exclusive options. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
