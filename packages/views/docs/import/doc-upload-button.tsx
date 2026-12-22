"use client";

import { Upload } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { useDocsForkT } from "../i18n";
import { useDocDestinationLabel } from "./use-doc-destination-label";
import type { DocImportDestination } from "./use-doc-import";
import type { DocUpload } from "./use-doc-upload";

export function DocUploadButton({
  upload,
  destination,
  size = "sm",
}: {
  upload: DocUpload;
  destination: DocImportDestination;
  size?: "sm" | "default";
}) {
  const { t } = useDocsForkT();
  const labelOf = useDocDestinationLabel();
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      disabled={upload.pending}
      title={t(($) => $.import.destination, { destination: labelOf(destination) })}
      onClick={() => upload.pick(destination)}
    >
      <Upload aria-hidden="true" />
      {upload.pending ? t(($) => $.import.uploading) : t(($) => $.import.action)}
    </Button>
  );
}
