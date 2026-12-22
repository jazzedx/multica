"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createPersonalCopy } from "@multica/core/agents";
import { api, ApiError } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { useSquadComputerStore } from "@multica/core/issues/stores/squad-computer-store";
import { useModalStore } from "@multica/core/modals";
import { isRuntimeUsableForUser, runtimeDisplayLabel, runtimeListOptions } from "@multica/core/runtimes";
import type { Agent, AgentRuntime, SquadMember } from "@multica/core/types";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { OwnComputerRequired } from "../agents/shared/own-computer-required";
import { useT } from "../i18n";

type Setup = Awaited<ReturnType<typeof api.getSquadPersonalSetup>>;
type Choice = { runtimeId: string; remember: boolean };
type Prompt = {
  items: Setup["missing"];
  computers: AgentRuntime[];
  finish: (choice: Choice | null) => void;
};

function ComputerDialog({ items, computers, finish, keepFormOpen }: Prompt & { keepFormOpen: boolean }) {
  const { t } = useT("squads");
  const [selected, select] = useState(computers.length === 1 ? computers[0]?.id : undefined);
  const [remember, setRemember] = useState(true);
  // The ordinary issue draft outlives its form. An isolated one (opened from a
  // comment or a document) ends with it, so that form has to stay open.
  const draftEndsWithForm = useIssueDraftStore((s) => s.isolatedDraftBackup !== undefined);
  const leaveForRuntimes = () => {
    finish(null);
    useModalStore.getState().close();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) finish(null); }}>
      <DialogContent className="sm:max-w-md" onKeyDown={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{t(($) => $.setup.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.setup.description)}</DialogDescription>
        </DialogHeader>
        <ul className="max-h-32 overflow-y-auto text-body">
          {items.map((item) => <li key={item.id} className="wrap-anywhere">{item.name}</li>)}
        </ul>
        {items.some((item) => item.existing_id) && <p className="text-body">{t(($) => $.setup.restore)}</p>}
        {computers.length === 0 ? (
          <OwnComputerRequired newTab={draftEndsWithForm || keepFormOpen} onNavigate={leaveForRuntimes} />
        ) : (
          <>
            <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
              {computers.map((rt) => (
                <Button key={rt.id} type="button" variant={selected === rt.id ? "secondary" : "outline"}
                  className="w-full justify-between" aria-pressed={selected === rt.id} onClick={() => select(rt.id)}>
                  <span className="truncate">{runtimeDisplayLabel(rt)}</span>
                  {rt.status !== "online" && <span className="text-caption">{t(($) => $.setup.offline)}</span>}
                </Button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-body">
              <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
              {t(($) => $.setup.remember)}
            </label>
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => finish(null)}>{t(($) => $.setup.cancel)}</Button>
          <Button type="button" disabled={!selected} onClick={() => selected && finish({ runtimeId: selected, remember })}>
            {t(($) => $.setup.confirm)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The calling composer keeps its normal single-flight guard and draft. Only
// the caller submits the issue, and only after setup has been verified.
// `keepFormOpen` is for a form holding input its draft does not keep, such as a
// new issue's parent: the way to the Runtimes page must not close it.
export function useSquadSetup(wsId: string, { keepFormOpen = false } = {}) {
  const { t } = useT("squads");
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const pending = useRef<Prompt["finish"] | null>(null);
  const active = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(() => () => {
    generation.current++;
    pending.current?.(null);
  }, [wsId]);

  /**
   * `allowRefused` is for a write worth making even when nothing will run: a
   * viewer who may not run the squad has nothing to set up, so a 403 from the
   * first check resolves to true and the server declines the run by itself.
   */
  async function prepare(squadId: string, { allowRefused = false } = {}): Promise<boolean> {
    if (active.current) return false;
    active.current = true;
    const attempt = generation.current;
    const user = useAuthStore.getState().user;
    const current = () => generation.current === attempt && useAuthStore.getState().user?.id === user?.id;
    try {
      if (!user) return false;
      // A squad without shared roles needs no setup. Only trust a fresh
      // roster: squad events merely invalidate the cached query once the
      // squad page is gone, so an invalidated or missing roster may lack a
      // newly added shared role; ask the server then.
      const rosterState = qc.getQueryState<SquadMember[]>(workspaceKeys.squadMembers(wsId, squadId));
      const roster = rosterState && !rosterState.isInvalidated ? rosterState.data : undefined;
      if (roster && !roster.some((m) => m.use_personal_runtime)) {
        // The leader can enable sharing without editing the roster.
        const agents = qc.getQueryState<Agent[]>(workspaceKeys.agents(wsId));
        const roles = new Set(agents?.data?.filter((agent) => agent.share_definition).map((agent) => agent.id));
        if (!agents?.isInvalidated && !roster.some((m) => m.member_type === "agent" && roles.has(m.member_id))) return true;
      }
      const check = async () => {
        const setup = await api.getSquadPersonalSetup(squadId);
        if (!current() || setup.workspace_id !== wsId || setup.user_id !== user.id) return null;
        return setup.missing;
      };
      let items: Setup["missing"] | null;
      try {
        items = await check();
      } catch (err) {
        if (allowRefused && current() && err instanceof ApiError && err.status === 403) return true;
        throw err;
      }
      if (!items) return false;
      if (!items.length) return true;
      const ownComputers = async () =>
        // Always fetch live (and refresh the shared cache): a computer
        // connected moments ago must be offered.
        (await qc.fetchQuery({ ...runtimeListOptions(wsId), staleTime: 0 })).filter((rt) =>
          rt.workspace_id === wsId && rt.owner_id === user.id && isRuntimeUsableForUser(rt, user.id),
        );
      const computers = await ownComputers();
      if (!current()) return false;
      const scope = [user.id, wsId, squadId].join(":");
      const prefs = useSquadComputerStore.getState();
      const saved = prefs.defaults[scope];
      const reuse = saved && computers.some((rt) => rt.id === saved) && items.every((item) => !item.existing_id);
      const choice = reuse
        ? { runtimeId: saved, remember: true }
        : await new Promise<Choice | null>((resolve) => {
          const finish = (value: Choice | null) => {
            if (pending.current !== finish) return;
            pending.current = null;
            if (current()) setPrompt(null);
            resolve(value);
          };
          pending.current = finish;
          setPrompt({ items, computers, finish });
        });
      if (!choice || !current()) return false;
      // A different tab may have created the copy while the prompt was open.
      // Never move an existing binding or silently accept a new roster item.
      const fresh = reuse ? items : await check();
      if (!fresh) return false;
      if (fresh.some((item) => !items.some((prev) => prev.id === item.id && prev.existing_id === item.existing_id))) {
        throw new Error(t(($) => $.setup.changed));
      }
      for (const item of fresh) {
        if (!current()) return false;
        if (item.existing_id) {
          await api.updateAgent(item.existing_id, { runtime_id: choice.runtimeId, definition_squad_id: squadId });
        } else {
          await createPersonalCopy(qc, wsId, { source: item, user, runtimeId: choice.runtimeId, squadId });
        }
      }
      if (!current()) return false;
      const remaining = await check();
      if (!remaining) return false;
      if (remaining.length) throw new Error(t(($) => $.setup.changed));
      if (!reuse) prefs.remember(scope, choice.remember ? choice.runtimeId : null);
      return true;
    } finally {
      active.current = false;
    }
  }

  return { prepare, dialog: prompt && <ComputerDialog {...prompt} keepFormOpen={keepFormOpen} /> };
}
