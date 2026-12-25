"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CopyCheckIcon } from "@multica/ui/components/common/copy-check-icon";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { copyText } from "@multica/ui/lib/clipboard";
import { useT } from "../../i18n";

export function SettingsCopyButton({ value, label, variant = "ghost" }: {
  value: string;
  label: string;
  variant?: "ghost" | "outline";
}) {
  const { t } = useT("settings");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const ok = await copyText(value);
    setCopied(ok);
    if (ok) toast.success(t(($) => $.vcs.copied));
    else toast.error(t(($) => $.vcs.copy_failed));
  }

  return (
    <IconButton type="button" variant={variant} size="icon-sm" className="shrink-0" label={label} onClick={copy}>
      <CopyCheckIcon copied={copied} />
    </IconButton>
  );
}
