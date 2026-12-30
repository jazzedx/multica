"use client";

import { WelinkLogTab } from "@multica/custom-overview/welink-log";
import { WeLinkLogSlot } from "@multica/views/welink-notify";
import { PlatformAdminsPage } from "@multica/custom-overview/platform";
import { Shield } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { SettingsPage } from "@multica/views/settings";

// VTX-427: the platform admins page moved into Settings › Platform. The
// settings page stays free of custom imports; this route hands it the tab.
export default function SettingsRoutePage() {
  const { t } = useT("settings");
  return (
    <WeLinkLogSlot.Provider value={WelinkLogTab}>
      <SettingsPage
        extraPlatformTabs={[
          {
            value: "platform-admins",
            label: t(($) => $.page.tabs.platform_admins),
            icon: Shield,
            content: <PlatformAdminsPage embedded />,
          },
        ]}
      />
    </WeLinkLogSlot.Provider>
  );
}
