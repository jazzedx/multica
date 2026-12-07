"use client";

import { use } from "react";
import { RepositoryDetailPage } from "@multica/views/resources";

export default function Page({ params }: { params: Promise<{ repositoryId: string }> }) {
  const { repositoryId } = use(params);
  return <RepositoryDetailPage repositoryId={repositoryId} />;
}
