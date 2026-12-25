"use client";

import { use } from "react";
import { ServerDetailPage } from "@multica/views/resources";

export default function Page({ params }: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = use(params);
  return <ServerDetailPage connectionId={connectionId} />;
}
