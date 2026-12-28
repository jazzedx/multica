"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { MyWorkSegment } from "@multica/core/issue-views/builtin-issue-views";

export interface MyWorkViewValue {
  /** The open view is the built-in My work. */
  active: boolean;
  /** The relation segment My work is narrowed to. */
  segment: MyWorkSegment;
}

const MyWorkViewContext = createContext<MyWorkViewValue>({ active: false, segment: "all" });

export function MyWorkViewProvider({
  value,
  children,
}: {
  value: MyWorkViewValue;
  children: ReactNode;
}) {
  return <MyWorkViewContext.Provider value={value}>{children}</MyWorkViewContext.Provider>;
}

export function useMyWorkView(): MyWorkViewValue {
  return useContext(MyWorkViewContext);
}
