"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { isImeComposing } from "@multica/core/utils";
import { ApiError } from "@multica/core/api";
import { useUpdateDeliveryPackage } from "@multica/core/delivery";
import type { DeliveryRow } from "@multica/core/types";
import { useBoardsT } from "../i18n";
import { DELIVERY_CATEGORY_IDS } from "./delivery-model";

const FIELD_MAX_LEN = 500;

/**
 * The inline editor, sitting under the project row and above its drill-down.
 * The three fields are the only things this board writes; the project's own
 * name, owner and dates belong to the project page.
 */
export function DeliveryInlineEdit({
  row,
  onClose,
}: {
  row: DeliveryRow;
  onClose: () => void;
}) {
  const { t } = useBoardsT();
  const save = useUpdateDeliveryPackage();
  const [category, setCategory] = useState(row.delivery?.category_id ?? "");
  const [artifact, setArtifact] = useState(row.delivery?.delivery_artifact ?? "");
  const [target, setTarget] = useState(row.delivery?.delivery_target ?? "");
  const [error, setError] = useState<string | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    firstFieldRef.current?.focus();
  }, []);

  const categoryItems = DELIVERY_CATEGORY_IDS.map((id) => ({
    value: id,
    label:
      id === ""
        ? t(($) => $.delivery.category.none)
        : t(($) => $.delivery.category[id as "pipeline" | "product" | "delivery" | "toolkit"]),
  }));

  const submit = () => {
    if (save.isPending) return;
    if (Array.from(artifact).length > FIELD_MAX_LEN || Array.from(target).length > FIELD_MAX_LEN) {
      setError(t(($) => $.delivery.edit.too_long));
      return;
    }
    setError(null);
    save.mutate(
      {
        projectId: row.project.id,
        category_id: category,
        delivery_artifact: artifact,
        delivery_target: target,
      },
      {
        onSuccess: (saved) => {
          if (saved) onClose();
          else setError(t(($) => $.delivery.edit.failed));
        },
        onError: (err: unknown) => {
          // The server is the authority on who may write. A 403 here means the
          // cached can_edit was optimistic, so the message says who can.
          setError(
            err instanceof ApiError && err.status === 403
              ? t(($) => $.delivery.edit.forbidden)
              : t(($) => $.delivery.edit.failed),
          );
        },
      },
    );
  };

  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-border bg-surface-hover/40 px-3 py-2.5">
      <label className="flex flex-col gap-1">
        <span className="text-caption text-muted-foreground">
          {t(($) => $.delivery.columns.category)}
        </span>
        <Select
          items={categoryItems}
          value={category}
          onValueChange={(next) => setCategory(String(next ?? ""))}
        >
          <SelectTrigger size="sm" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {categoryItems.map((item) => (
              <SelectItem key={item.value || "none"} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>

      <label className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="text-caption text-muted-foreground">
          {t(($) => $.delivery.columns.artifact)}
        </span>
        <Input
          ref={firstFieldRef}
          value={artifact}
          onChange={(event) => setArtifact(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>

      <label className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="text-caption text-muted-foreground">
          {t(($) => $.delivery.columns.target)}
        </span>
        <Input
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>

      <div className="flex items-center gap-2">
        <Button size="sm" onClick={submit} disabled={save.isPending}>
          {save.isPending ? t(($) => $.delivery.edit.saving) : t(($) => $.delivery.edit.save)}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={save.isPending}>
          {t(($) => $.delivery.edit.cancel)}
        </Button>
      </div>

      {error ? (
        <p className="w-full text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
