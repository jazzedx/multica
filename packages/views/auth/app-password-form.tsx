"use client";

import { useState, type FormEvent } from "react";
import { api } from "@multica/core/api";
import type { User } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";

type Props = { onSignIn: (user: User) => Promise<void>; firstLogin?: boolean } | { onChanged: () => void };
type Step = { kind: "initial" | "activation" } | { kind: "existing"; identifier: string }
  | { kind: "first-change"; identifier: string; temporary: string };

export function AppPasswordForm(props: Props) {
  const { t } = useT("auth");
  const changing = "onChanged" in props;
  const [step, setStep] = useState<Step>({ kind: "initial" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const starting = !changing && props.firstLogin && step.kind === "initial";
  const activating = step.kind === "activation";
  const firstChange = step.kind === "first-change";
  const settingPassword = activating || changing || firstChange;

  if (!api.passwordTransportAvailable() || (changing && api.getToken())) {
    return <p role="alert">{t(($) => $.member.connection)}</p>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const identifier = "identifier" in step ? step.identifier : String(data.get("identifier") ?? "").trim();
    const passphrase = String(data.get("passphrase") ?? "");
    if (settingPassword && (Array.from(passphrase).length < 15 || new TextEncoder().encode(passphrase).length > 1024)) {
      setError(t(($) => $.member.policy));
      return;
    }
    setError("");
    setBusy(true);
    let activated = false;
    try {
      if ("onChanged" in props) {
        await api.changePassword(String(data.get("current")), passphrase);
        form.reset();
        props.onChanged();
        return;
      }
      if (starting) {
        const temporary = await api.startPasswordLogin(identifier);
        setStep(temporary === null ? { kind: "existing", identifier } : { kind: "first-change", identifier, temporary });
        return;
      }
      if (activating) {
        await api.activatePassword(identifier, String(data.get("activation")), passphrase);
        activated = true;
      }
      const user = step.kind === "first-change"
        ? await api.finishFirstPassword(identifier, step.temporary, passphrase)
        : await api.loginWithPassword(identifier, passphrase);
      form.reset();
      if (user === null) {
        setStep({ kind: "first-change", identifier, temporary: passphrase });
        return;
      }
      setStep({ kind: "initial" });
      await props.onSignIn(user);
    } catch {
      if (activated) {
        form.reset();
        setStep({ kind: "initial" });
        setError(t(($) => $.member.activated));
      } else {
        setError(t(($) => $.member.failed));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form key={step.kind} method="post" onSubmit={submit} className="space-y-4 ph-no-capture">
      <fieldset disabled={busy} className="space-y-4">
        {!changing && (
          <label className="grid gap-2">{t(($) => $.member.identifier)}
            <Input name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} required
              defaultValue={"identifier" in step ? step.identifier : ""} readOnly={"identifier" in step} />
          </label>
        )}
        {activating && (
          <label className="grid gap-2">{t(($) => $.member.activation)}
            <Input name="activation" type="password" autoComplete="one-time-code" required />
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
        {settingPassword && <p className="text-body text-muted-foreground">{t(($) => $.member.policy)}</p>}
        {error && <p role="alert" className="text-body text-destructive">{error}</p>}
        <Button type="submit" className={changing ? undefined : "w-full"}>
          {starting ? t(($) => $.signin.continue) : firstChange ? t(($) => $.member.set_signin) : changing ? t(($) => $.member.change) : activating ? t(($) => $.member.activate_signin) : t(($) => $.member.signin)}
        </Button>
        {!changing && !firstChange && (
          <Button type="button" className="w-full" variant="ghost" onClick={() => {
            setStep({ kind: step.kind === "initial" ? "activation" : "initial" });
            setError("");
          }}>{step.kind !== "initial" ? t(($) => $.web.callback.back_to_login) : props.firstLogin ? t(($) => $.member.legacy_link) : t(($) => $.member.activate)}</Button>
        )}
      </fieldset>
    </form>
  );
}
