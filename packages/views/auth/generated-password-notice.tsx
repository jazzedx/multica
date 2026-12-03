"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { useT } from "../i18n";

export type PasswordReminder = { generated?: string };
type Notice = PasswordReminder & { userId: string };
const NoticeContext = createContext<((notice: Notice) => void) | null>(null);

export function useGeneratedPasswordNotice() {
  return useContext(NoticeContext);
}

// The browser owns this transient disclosure across client-side navigation,
// including the first workspace screen. Closing it releases the only UI copy.
export function GeneratedPasswordNoticeProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  return (
    <NoticeContext.Provider value={setNotice}>
      {children}
      {notice && <SessionNotice notice={notice} clear={() => setNotice(null)} />}
    </NoticeContext.Provider>
  );
}

function SessionNotice({ notice, clear }: { notice: Notice; clear: () => void }) {
  const matches = useAuthStore((state) => state.user?.id === notice.userId);
  useEffect(() => {
    if (!matches) clear();
  }, [matches, clear]);
  return matches ? <GeneratedPasswordNotice value={notice.generated} onDone={clear} /> : null;
}

export function GeneratedPasswordNotice({ value, onDone }: { value?: string; onDone: () => void }) {
  const { t } = useT("auth");
  return (
    <Dialog open>
      <DialogContent showCloseButton={false} className="ph-no-capture ph-no-record">
        <DialogHeader>
          <DialogTitle>{value ? t(($) => $.member.generated_title) : t(($) => $.member.change)}</DialogTitle>
          <DialogDescription>{value ? t(($) => $.member.generated_hint) : t(($) => $.member.change_hint)}</DialogDescription>
        </DialogHeader>
        {value && <code className="ph-mask select-all whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono" dir="ltr">{value}</code>}
        <DialogFooter>
          <Button onClick={onDone}>{t(($) => $.signin.continue)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
