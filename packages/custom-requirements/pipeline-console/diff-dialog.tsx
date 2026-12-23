import { cn } from "@multica/ui/lib/utils";
import { buttonClass, Panel } from "./primitives";

export interface DiffDialogItem {
  key: string;
  scope?: string;
  label: string;
  before: string;
  after: string;
}

export function DiffConfirmDialog({
  title,
  subtitle,
  items,
  beforeLabel,
  afterLabel,
  confirmLabel,
  cancelLabel,
  confirming,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  subtitle: string;
  items: DiffDialogItem[];
  beforeLabel: string;
  afterLabel: string;
  confirmLabel: string;
  cancelLabel: string;
  confirming?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[#0f172a]/45 p-4"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !confirming) onCancel();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-2xl">
        <Panel
          as="div"
          className="flex max-h-[80vh] w-full flex-col overflow-hidden p-0"
        >
        <div className="border-b border-[#eef2f7] px-4 py-3">
          <h2 className="text-[15px] font-bold text-[#0f172a]">{title}</h2>
          <p className="mt-0.5 text-[12px] text-[#64748b]">{subtitle}</p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ul className="space-y-2">
            {items.map((item) => (
              <li
                key={item.key}
                className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-3 py-2 text-[12px]"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.scope ? (
                    <span className="font-mono text-[10.5px] text-[#4f46e5]">{item.scope}</span>
                  ) : null}
                  <span className="font-semibold text-[#0f172a]">{item.label}</span>
                </div>
                <div className="mt-1 grid gap-1 sm:grid-cols-2">
                  <div className="rounded-md border border-[#fee2e2] bg-[#fef3f2] px-2 py-1">
                    <div className="text-[10px] font-semibold text-[#b42318]">{beforeLabel}</div>
                    <div className="mt-0.5 break-words whitespace-pre-wrap text-[11.5px] text-[#7a271a]">
                      {item.before}
                    </div>
                  </div>
                  <div className="rounded-md border border-[#dcfce7] bg-[#ecfdf3] px-2 py-1">
                    <div className="text-[10px] font-semibold text-[#067647]">{afterLabel}</div>
                    <div className="mt-0.5 break-words whitespace-pre-wrap text-[11.5px] text-[#085d3a]">
                      {item.after}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {error ? (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[12px] text-[#b42318]"
            >
              {error}
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[#eef2f7] px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={confirming}
            className={cn(buttonClass.base, buttonClass.default)}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirming}
            className={cn(buttonClass.base, buttonClass.primary)}
          >
            {confirming ? "…" : confirmLabel}
          </button>
        </div>
        </Panel>
      </div>
    </div>
  );
}
