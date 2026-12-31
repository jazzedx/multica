"use client";

import { Check } from "@multica/ui/icons";
import type { AppsOverview } from "@multica/core/types";
import { nativeAppKind } from "../../common/native-app";
import { useT } from "../../i18n";
import { useForkAppsT } from "../i18n";
import { useWelinkNotifyT } from "../../welink-notify/i18n";
import { ObjectPanelSection } from "../../layout/object-page";

const CLASSES = ["read", "write", "send", "delete", "share"] as const;

/** The kinds of action an agent with this app can take. */
export function AppCapabilitiesCard({ slug, overview }: { slug?: string; overview?: AppsOverview }) {
  const { t } = useT("settings");
  const { t: tf } = useForkAppsT();
  const { t: tw } = useWelinkNotifyT();
  const nativeKind = nativeAppKind(slug, overview);
  if (nativeKind === "welink") {
    return (
      <ObjectPanelSection title={t(($) => $.connected_apps.app_page.capabilities_title)}>
        <ul className="space-y-1.5">
          <li className="flex items-start gap-2 text-caption">
            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-success" />
            <span>
              <span className="font-medium">{tw(($) => $.capabilities.query_title)}</span>
              <span className="text-muted-foreground"> · {tw(($) => $.capabilities.query_detail)}</span>
            </span>
          </li>
          <li className="flex items-start gap-2 text-caption">
            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-success" />
            <span>
              <span className="font-medium">{tw(($) => $.capabilities.send_title)}</span>
              <span className="text-muted-foreground"> · {tw(($) => $.capabilities.send_detail)}</span>
            </span>
          </li>
        </ul>
        <p className="pt-2 text-caption text-muted-foreground">{tw(($) => $.capabilities.note)}</p>
      </ObjectPanelSection>
    );
  }
  return (
    <ObjectPanelSection title={t(($) => $.connected_apps.app_page.capabilities_title)}>
      <ul className="space-y-1.5">
        {CLASSES.map((cls) => (
          <li key={cls} className="flex items-start gap-2 text-caption">
            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-success" />
            <span>
              <span className="font-medium">{t(($) => $.connected_apps.classes[cls].label)}</span>
              <span className="text-muted-foreground"> · {t(($) => $.connected_apps.classes[cls].description)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="pt-2 text-caption text-muted-foreground">
        {nativeKind === "lark"
          ? t(($) => $.connected_apps.lark_connect.capabilities_note)
          : nativeKind === "dingtalk"
            ? t(($) => $.connected_apps.dingtalk_connect.capabilities_note)
            : nativeKind === "site"
              ? tf(($) => $.site.capabilities_note, { app: slug ?? "" })
              : nativeKind === "welink"
                ? tw(($) => $.app_access_level.hint)
                : t(($) => $.connected_apps.app_page.capabilities_note)}
      </p>
    </ObjectPanelSection>
  );
}
