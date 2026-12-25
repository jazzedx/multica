"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "@multica/core/api";
import type { User } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";
import type { PasswordReminder } from "./generated-password-notice";

type Props = {
  defaultEmail: string;
  onUsePassword: (email: string) => void;
  onForgotPassword: (email: string) => void;
  onSignIn: (user: User, reminder?: PasswordReminder) => Promise<void>;
};

export function MemberEmailForm({ defaultEmail, onUsePassword, onForgotPassword, onSignIn }: Props) {
  const { t } = useT("auth");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cooldown, setCooldown] = useState(0);

  function currentEmail(form: HTMLFormElement | null) {
    return email || String(new FormData(form ?? undefined).get("email") ?? "").trim();
  }

  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function send(address: string) {
    setBusy(true);
    setError("");
    try {
      await api.sendMemberCode(address);
      setEmail(address);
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
    if (!email) {
      await send(String(data.get("email")).trim());
      return;
    }
    const code = String(data.get("code"));
    event.currentTarget.reset();
    setBusy(true);
    setError("");
    try {
      const result = await api.verifyMemberCode(email, code, String(data.get("new-password") ?? "") || undefined);
      await onSignIn(result.user, result.temporary ? { generated: result.temporary } : undefined);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? t(($) => $.member.wait) : t(($) => $.errors.code_invalid));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form key={email} method="post" onSubmit={submit} className="space-y-4 ph-no-capture">
      <fieldset disabled={busy} className="space-y-4">
        {email ? (
          <>
            <p className="text-body text-muted-foreground">{t(($) => $.member.code_sent, { email })}</p>
            <label className="grid gap-2">{t(($) => $.member.code)}
              <Input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoFocus required />
            </label>
            <details className="text-body">
              <summary className="cursor-pointer">{t(($) => $.member.first_password_option)}</summary>
              <label className="mt-2 grid gap-2">{t(($) => $.member.new)}
                <Input name="new-password" type="password" autoComplete="new-password" />
              </label>
            </details>
          </>
        ) : (
          <label className="grid gap-2">{t(($) => $.common.email)}
            <Input name="email" type="email" defaultValue={defaultEmail} autoComplete="email" autoCapitalize="none" autoFocus required />
          </label>
        )}
        {error && <p role="alert" className="text-body text-destructive">{error}</p>}
        <Button type="submit" className="w-full">{email ? t(($) => $.member.signin) : t(($) => $.member.send_code)}</Button>
        {email && <Button type="button" variant="outline" className="w-full" disabled={cooldown > 0} onClick={() => void send(email)}>
          {cooldown ? t(($) => $.verify.resend_cooldown, { seconds: cooldown }) : t(($) => $.verify.resend)}
        </Button>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" onClick={(event) => onUsePassword(currentEmail(event.currentTarget.form))}>{t(($) => $.member.use_password)}</Button>
          <Button type="button" variant="ghost" onClick={(event) => onForgotPassword(currentEmail(event.currentTarget.form))}>{t(($) => $.member.forgot_password)}</Button>
        </div>
      </fieldset>
    </form>
  );
}
