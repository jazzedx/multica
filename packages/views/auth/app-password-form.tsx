"use client";

import { useState, type FormEvent } from "react";
import { api } from "@multica/core/api";
import { ApiError } from "@multica/core/api/errors";
import type { User } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";

import { MemberEmailForm } from "./member-email-form";
import { PasswordResetDialog } from "./password-reset-dialog";
import { GeneratedPasswordNotice, type PasswordReminder } from "./generated-password-notice";

type Props = { onSignIn: (user: User, reminder?: PasswordReminder) => Promise<void>; firstLogin?: boolean; emailCodeLogin?: boolean; handoff?: boolean } | { onChanged: () => void };
type Step = { kind: "initial" } | { kind: "existing"; identifier: string }
  | { kind: "first-change"; identifier: string; temporary: string };

export function AppPasswordForm(props: Props) {
  const { t } = useT("auth");
  const changing = "onChanged" in props;
  const [step, setStep] = useState<Step>({ kind: "initial" });
  const [busy, setBusy] = useState(false);
  const [loginMethod, setLoginMethod] = useState<"email" | "password" | "recovered">("email");
  const [recoveryEmail, setRecoveryEmail] = useState<string | null>(null);
  const [identifierDraft, setIdentifierDraft] = useState("");
  const [handoff, setHandoff] = useState<{ user: User; reminder: PasswordReminder } | null>(null);
  const [error, setError] = useState("");
  const emailCodeLogin = !changing && props.emailCodeLogin;
  const starting = !changing && !emailCodeLogin && props.firstLogin && step.kind === "initial";
  const settingPassword = changing || step.kind === "first-change";

  if (!api.passwordTransportAvailable() || (changing && api.getToken())) {
    return <p role="alert">{t(($) => $.member.connection)}</p>;
  }

  async function signIn(user: User, reminder?: PasswordReminder) {
    if (!("onSignIn" in props)) return;
    if (props.handoff && reminder) {
      setHandoff({ user, reminder });
      return;
    }
    await props.onSignIn(user, reminder);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const identifier = "identifier" in step ? step.identifier : String(data.get("identifier") ?? "").trim();
    const passphrase = String(data.get("passphrase") ?? "");
    if (!starting && !passphrase) return;
    setError("");
    setBusy(true);
    try {
      if ("onChanged" in props) {
        await api.changePassword(String(data.get("current")), passphrase);
        form.reset();
        props.onChanged();
        return;
      }
      if (starting) {
        const result = await api.startPasswordLogin(identifier);
        if (result.kind === "registered") {
          form.reset();
          await signIn(result.user, { generated: result.temporary });
        } else {
          setStep({ ...result, identifier });
        }
        return;
      }
      const result = step.kind === "first-change"
        ? { user: await api.finishFirstPassword(identifier, step.temporary, passphrase), mustChangePassword: false }
        : await api.loginWithPassword(identifier, passphrase);
      form.reset();
      if (result === null) {
        setStep({ kind: "first-change", identifier, temporary: passphrase });
        return;
      }
      setStep({ kind: "initial" });
      await signIn(result.user, result.mustChangePassword ? {} : undefined);
    } catch (err) {
      // Classify by HTTP status: only a credential rejection asks the user to
      // re-check their input; lockouts, origin refusals and outages say so.
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 429 ? t(($) => $.member.wait)
          : status === 403 ? t(($) => $.member.connection)
          : status === 400 || status === 401
            ? (emailCodeLogin ? t(($) => $.member.email_password_failed) : t(($) => $.member.failed))
            : t(($) => $.member.unavailable),
      );
    } finally {
      setBusy(false);
    }
  }

  if (handoff && "onSignIn" in props) {
    return <GeneratedPasswordNotice value={handoff.reminder.generated} onDone={() => {
      setHandoff(null);
      void props.onSignIn(handoff.user).catch(() => setError(t(($) => $.member.failed)));
    }} />;
  }

  const recoveryDialog = recoveryEmail !== null && (
    <PasswordResetDialog
      defaultEmail={recoveryEmail}
      onClose={() => setRecoveryEmail(null)}
      onReset={(email) => {
        setRecoveryEmail(null);
        setIdentifierDraft(email);
        setLoginMethod("recovered");
        setError("");
      }}
    />
  );
  if (emailCodeLogin && loginMethod === "email") {
    return (
      <>
        <MemberEmailForm
          defaultEmail={identifierDraft}
          onForgotPassword={setRecoveryEmail}
          onUsePassword={(email) => {
            setIdentifierDraft(email);
            setLoginMethod("password");
          }}
          onSignIn={signIn}
        />
        {recoveryDialog}
      </>
    );
  }

  return (
    <>
      <form key={`${step.kind}-${loginMethod}-${identifierDraft}`} method="post" onSubmit={submit} className="space-y-4 ph-no-capture">
        <fieldset disabled={busy} className="space-y-4">
          {loginMethod === "recovered" && <p role="status" className="text-body">{t(($) => $.member.reset_done)}</p>}
          {!changing && (
            <label className="grid gap-2">{emailCodeLogin ? t(($) => $.common.email) : t(($) => $.member.identifier)}
              <Input name="identifier" type={emailCodeLogin ? "email" : "text"} autoComplete="username" autoCapitalize="none" spellCheck={false} required
                defaultValue={"identifier" in step ? step.identifier : identifierDraft} readOnly={"identifier" in step} />
            </label>
          )}
          {changing && (
            <label className="grid gap-2">{t(($) => $.member.current)}
              <Input name="current" type="password" autoComplete="current-password" required />
            </label>
          )}
          {!starting && (
            <label className="grid gap-2">{settingPassword ? t(($) => $.member.new) : t(($) => $.member.secret)}
              <Input name="passphrase" type="password" autoComplete={settingPassword ? "new-password" : "current-password"} required />
            </label>
          )}
          {error && <p role="alert" className="text-body text-destructive">{error}</p>}
          <Button type="submit" className={changing ? undefined : "w-full"}>
            {starting ? t(($) => $.signin.continue) : step.kind === "first-change" ? t(($) => $.member.set_signin) : changing ? t(($) => $.member.change) : t(($) => $.member.signin)}
          </Button>
          {emailCodeLogin && step.kind === "initial" && (
            <div className="space-y-2">
              <Button type="button" variant="outline" className="w-full" onClick={(event) => {
                const identifier = String(new FormData(event.currentTarget.form ?? undefined).get("identifier") ?? "").trim();
                setIdentifierDraft(identifier.includes("@") ? identifier : "");
                setError("");
                setLoginMethod("email");
              }}>
                {t(($) => $.member.email_code_login)}
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={(event) => {
                setRecoveryEmail(String(new FormData(event.currentTarget.form ?? undefined).get("identifier") ?? "").trim());
              }}>{t(($) => $.member.forgot_password)}</Button>
            </div>
          )}
          {step.kind === "existing" && (
            <Button type="button" className="w-full" variant="ghost" onClick={() => {
              setStep({ kind: "initial" });
              setError("");
            }}>{t(($) => $.web.callback.back_to_login)}</Button>
          )}
        </fieldset>
      </form>
      {recoveryDialog}
    </>
  );
}
