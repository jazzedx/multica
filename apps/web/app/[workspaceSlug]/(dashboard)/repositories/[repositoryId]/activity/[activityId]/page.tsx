"use client";

import { use } from "react";
import { RepositoryActivityPage } from "@multica/views/resources";

export default function Page({ params }: { params: Promise<{ repositoryId: string; activityId: string }> }) {
  const { repositoryId, activityId } = use(params);
  return <RepositoryActivityPage repositoryId={repositoryId} activityId={activityId} />;
}
