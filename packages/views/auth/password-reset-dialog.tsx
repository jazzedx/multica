"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "@multica/core/api";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";

type Props = {
  defaultEmail: string;
  onClose: () => void;
  onReset: (email: string) => void;
};

export function PasswordResetDialog({ defaultEmail, onClose, onReset }: Props) {
  const { t } = useT("auth");
  const [sentTo, setSentTo] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function send(email: string) {
    setBusy(true);
    setError("");
    try {
      await api.requestPasswordReset(email);
      setSentTo(email);
      setCooldown(60);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? t(($) => $.member.wait) : t(($) => $.errors.send_failed));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    if (!sentTo) {
      await send(String(data.get("email")).trim());
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.confirmPasswordReset(sentTo, String(data.get("code")), String(data.get("new-password")));
      onReset(sentTo);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) setError(t(($) => $.member.wait));
      else if (err instanceof ApiError && err.status === 400) setError(t(($) => $.errors.code_invalid));
      else setError(t(($) => $.member.reset_failed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="ph-no-capture ph-no-record">
        <DialogHeader>
          <DialogTitle>{t(($) => $.member.reset_password)}</DialogTitle>
          <DialogDescription>{sentTo ? t(($) => $.member.reset_sent, { email: sentTo }) : t(($) => $.member.reset_hint)}</DialogDescription>
        </DialogHeader>
        <form key={sentTo} method="post" onSubmit={submit}>
          <fieldset disabled={busy} className="space-y-4">
            {sentTo ? (
              <>
                <label className="grid gap-2">{t(($) => $.member.code)}
                  <Input name="code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" autoFocus required />
                </label>
                <label className="grid gap-2">{t(($) => $.member.new)}
                  <Input name="new-password" type="password" autoComplete="new-password" required />
                </label>
              </>
            ) : (
              <label className="grid gap-2">{t(($) => $.common.email)}
                <Input name="email" type="email" autoComplete="email" autoCapitalize="none" defaultValue={defaultEmail} autoFocus required />
              </label>
            )}
            {error && <p role="alert" className="text-body text-destructive">{error}</p>}
            <DialogFooter>
              {sentTo && <Button type="button" variant="outline" disabled={cooldown > 0} onClick={() => void send(sentTo)}>
                {cooldown ? t(($) => $.verify.resend_cooldown, { seconds: cooldown }) : t(($) => $.verify.resend)}
              </Button>}
              <Button type="submit" aria-busy={busy}>{sentTo ? t(($) => $.member.reset_password) : t(($) => $.member.send_reset_code)}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
