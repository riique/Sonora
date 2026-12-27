import ReactMarkdown from "react-markdown";

/**
 * Renders the persisted pronunciation report without assuming a fixed model
 * response schema. The evaluator returns Markdown and older history entries
 * may use different headings, so the renderer keeps every section while
 * presenting it with the same quiet list grammar as the rest of the product.
 */
export function PronunciationEvaluation({ markdown }: { markdown: string }) {
  return (
    <section className="mt-6 border-t border-line pt-4" aria-label="Avaliação de pronúncia">
      <h3 className="text-[15px] font-semibold leading-6">Avaliação de pronúncia</h3>
      <div className="pt-2">
        <ReactMarkdown
          components={{
            h1: ({ children }) => <h4 className="mb-3 mt-6 first:mt-0 text-[15px] font-semibold text-ink">{children}</h4>,
            h2: ({ children }) => <h4 className="mb-2 mt-6 first:mt-0 border-b border-line pb-2 text-[13px] font-semibold text-ink">{children}</h4>,
            h3: ({ children }) => <h5 className="mb-2 mt-5 text-[13px] font-semibold text-ink">{children}</h5>,
            p: ({ children }) => <p className="my-2 text-ink">{children}</p>,
            ul: ({ children }) => <ul className="my-3 space-y-1.5 pl-5 marker:text-muted">{children}</ul>,
            ol: ({ children }) => <ol className="my-3 list-decimal space-y-1.5 pl-5 marker:text-muted">{children}</ol>,
            li: ({ children }) => <li className="pl-1 text-ink">{children}</li>,
            strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
            em: ({ children }) => <em className="text-muted">{children}</em>,
            blockquote: ({ children }) => <blockquote className="my-4 border-l-2 border-line-strong pl-4 text-muted">{children}</blockquote>,
            code: ({ children }) => <code className="rounded-[5px] bg-fill px-1.5 py-0.5 text-ink">{children}</code>,
            pre: ({ children }) => <pre className="my-4 max-h-72 overflow-auto whitespace-pre-wrap rounded-[8px] bg-fill p-4 text-ink">{children}</pre>,
            hr: () => <hr className="my-5 border-line" />,
            table: ({ children }) => <div className="my-4 overflow-auto"><table className="w-full border-collapse text-left ">{children}</table></div>,
            th: ({ children }) => <th className="border-b border-line px-3 py-2 font-semibold text-ink">{children}</th>,
            td: ({ children }) => <td className="border-b border-line px-3 py-2 text-muted">{children}</td>,
          }}
        >
          {markdown}
        </ReactMarkdown>
      </div>
    </section>
  );
}
