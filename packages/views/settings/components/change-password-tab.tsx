"use client";

import { useAuthStore } from "@multica/core/auth";
import { AppPasswordForm } from "../../auth/app-password-form";
import { useT } from "../../i18n";
import { SettingsTab } from "./settings-layout";

export function ChangePasswordTab() {
  const { t } = useT("auth");
  const userId = useAuthStore((state) => state.user?.id);
  return (
    <SettingsTab title={t(($) => $.member.change)} scope="account" description={t(($) => $.member.signout)}>
      <AppPasswordForm key={userId} onChanged={() => useAuthStore.getState().logout()} />
    </SettingsTab>
  );
}
