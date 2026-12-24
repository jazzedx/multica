"use client";

import {
  ArrowUpRight,
  BookOpen,
  Download,
  History,
  LogOut,
  Settings2,
  Shield,
} from "@multica/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { globalAdminsOptions } from "@multica/core/welink-notify";
import { useWorkspacePaths } from "@multica/core/paths";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { cn } from "@multica/ui/lib/utils";
import { useLogout } from "../auth";
import { docsLocalePrefix } from "../common/docs-locale";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import { isDesktopShell } from "../platform/local-directory";
import { DISCORD_URL, DiscordIcon } from "./discord";
import { CHANGELOG_URL, DOCS_URL, DOWNLOAD_URL } from "./help-links";
import { deploymentOffers } from "@multica/core/deployment";
import { RAIL_ICON_BUTTON_CLASS } from "./rail-styles";

function ExternalItem({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <DropdownMenuItem render={<a href={href} target="_blank" rel="noopener noreferrer" />}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ArrowUpRight className="size-3 text-faint-foreground" />
    </DropdownMenuItem>
  );
}

/** The signed-in user's menu at the foot of the rail. */
export function AccountMenu() {
  const { t, i18n } = useT("layout");
  const user = useAuthStore((s) => s.user);
  const p = useWorkspacePaths();
  const logout = useLogout();
  const name = user?.name ?? "";
  // Platform administrators (VTX-345) open their page from here. The entry
  // stays hidden until the identity lookup says yes, so a failure or a plain
  // member sees nothing.
  const isPlatformAdmin = useQuery(globalAdminsOptions()).data?.is_platform_admin === true;
  const avatar = (size: "md" | "lg") => (
    <ActorAvatar
      name={name}
      initials={(name || "U").charAt(0).toUpperCase()}
      avatarUrl={resolvePublicFileUrl(user?.avatar_url)}
      size={size}
    />
  );

  return (
    <DropdownMenu>
      <TooltipHint label={t(($) => $.account.trigger)} side="right">
        <DropdownMenuTrigger
          aria-label={t(($) => $.account.trigger)}
          className={cn(RAIL_ICON_BUTTON_CLASS, "rounded-full")}
        >
          {avatar("md")}
        </DropdownMenuTrigger>
      </TooltipHint>
      <DropdownMenuContent side="right" align="end" sideOffset={8} className="w-64">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          {avatar("lg")}
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium leading-tight">{user?.name}</p>
            <p className="truncate text-caption leading-tight text-muted-foreground">
              {user?.email}
            </p>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem render={<AppLink href={`${p.settings()}?tab=profile`} />}>
            <Settings2 />
            {t(($) => $.account.personal_settings)}
          </DropdownMenuItem>
          {isPlatformAdmin ? (
            <DropdownMenuItem render={<AppLink href={p.platformAdmins()} />}>
              <Shield />
              {t(($) => $.account.platform_admins)}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <ExternalItem
            href={`${DOCS_URL}${docsLocalePrefix(i18n.language)}`}
            icon={<BookOpen />}
            label={t(($) => $.help.docs)}
          />
          {deploymentOffers().marketing && <ExternalItem href={CHANGELOG_URL} icon={<History />} label={t(($) => $.help.changelog)} />}
          {deploymentOffers().marketing && <ExternalItem href={DISCORD_URL} icon={<DiscordIcon />} label={t(($) => $.help.discord)} />}
          {deploymentOffers().desktopApp && !isDesktopShell() && (
            <ExternalItem
              href={DOWNLOAD_URL}
              icon={<Download />}
              label={t(($) => $.help.download_desktop)}
            />
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={logout}>
            <LogOut />
            {t(($) => $.sidebar.log_out)}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
