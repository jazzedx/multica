"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { saveWatch, watchOptions, type RepositoryWatch } from "@multica/core/resources";
import { notificationPreferenceValue } from "@multica/core/notification-preferences/patch";
import { notificationPreferenceOptions } from "@multica/core/notification-preferences/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { memberListOptions } from "@multica/core/workspace/queries";
import { humanMembers } from "@multica/core/workspace/members";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import { useWatchT } from "./i18n";
import { selectClass } from "./shared";

type Target = { ws: string; id: string };

export function WatchButton({ ws, id }: Target) {
  const [open, setOpen] = useState(false);
  const { t } = useT("inbox");
  const query = useQuery({ ...watchOptions(ws, id), enabled: open, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t(($) => $.watch.title)}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>{t(($) => $.watch.title)}</DialogTitle>
          {query.isError ? (
            <Button variant="outline" onClick={() => void query.refetch()}>{t(($) => $.list.retry)}</Button>
          ) : query.isPending || query.isFetching ? (
            <p role="status">{t(($) => $.list.loading_selection)}</p>
          ) : (
            <WatchForm ws={ws} id={id} settings={query.data} close={() => setOpen(false)} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function WatchForm({ ws, id, settings, close }: Target & { settings: RepositoryWatch; close: () => void }) {
  const { t } = useT("inbox");
  const { t: common } = useT("common");
  const { t: watch } = useWatchT();
  const client = useQueryClient();
  const [initial] = useState(settings);
  const [preference, setPreference] = useState(initial.preference);
  const [branches, setBranches] = useState(initial.branches.join(", "));
  const [email, setEmail] = useState(initial.email);
  const [lark, setLark] = useState(initial.lark);
  const [owners, setOwners] = useState(initial.owners);
  const members = useQuery(memberListOptions(ws));
  const paths = useWorkspacePaths();
  // The server drops change alerts together with the agent activity group.
  const { data: notifications } = useQuery(notificationPreferenceOptions(ws));
  const muted = !!notifications &&
    notificationPreferenceValue(notifications.preferences, "agent_activity") === "muted";
  const people = humanMembers(members.data ?? []).filter((m) => m.role !== "guest");
  const available = initial.available;
  const updatingOwners = initial.can_manage && available &&
    (owners.length !== initial.owners.length || owners.some((owner) => !initial.owners.includes(owner)));
  const names = [...new Set(branches.split(/[,，]/).map((name) => name.trim()).filter(Boolean))];
  const save = useMutation({
    mutationFn: () => saveWatch(ws, id, {
      preference: available ? preference : "off",
      email: available && email,
      lark: available && lark,
      branches: names,
      ...(updatingOwners ? { owners, previous_owners: initial.owners } : {}),
    }),
    onSuccess: () => {
      close();
      void client.invalidateQueries({ queryKey: watchOptions(ws, id).queryKey });
    },
  });
  return (
    <form className="grid gap-4 text-body" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      {muted && (
        <p role="status">
          {watch(($) => $.muted)}{" "}
          <AppLink className="text-brand hover:underline" onClick={close}
            href={`${paths.settings()}?tab=notifications&section=agent_activity`}>
            {watch(($) => $.muted_link)}
          </AppLink>
        </p>
      )}
      <fieldset disabled={!available || save.isPending} className="grid gap-3">
        <legend className="mb-2 font-medium">{t(($) => $.watch.owners)}</legend>
        {initial.can_manage ? (
          <div className="max-h-32 space-y-1 overflow-auto rounded-md border p-2">
            {members.isError ? <Button type="button" variant="ghost" onClick={() => void members.refetch()}>{t(($) => $.list.retry)}</Button>
              : people.map((person) => (
                <label key={person.id} className="flex cursor-pointer items-center gap-2 py-1">
                  <Checkbox checked={owners.includes(person.id)}
                    onCheckedChange={(checked) => setOwners(checked ? [...owners, person.id] : owners.filter((v) => v !== person.id))} />
                  <span className="truncate">{person.name || person.email}</span>
                </label>
              ))}
          </div>
        ) : <p>{people.filter((m) => owners.includes(m.id)).map((m) => m.name).join(", ") || "—"}</p>}
        <label className="grid gap-1">{t(($) => $.watch.mine)}
          <select className={selectClass} value={preference} onChange={(e) => {
            const value = e.target.value;
            if (value === "auto" || value === "on" || value === "off") setPreference(value);
          }}>
            <option value="auto">{t(($) => $.watch.auto)}</option>
            <option value="on">{t(($) => $.watch.on)}</option>
            <option value="off">{t(($) => $.watch.off)}</option>
          </select>
        </label>
        <label className="grid gap-1">{t(($) => $.watch.branches)}
          <Input value={branches} onChange={(e) => setBranches(e.target.value)} required />
        </label>
        <p className="text-caption text-muted-foreground">{t(($) => $.watch.hint)}</p>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2"><Checkbox checked={email} onCheckedChange={setEmail} />{t(($) => $.watch.email)}</label>
          <label className="flex items-center gap-2"><Checkbox checked={lark} onCheckedChange={setLark} />{t(($) => $.watch.lark)}</label>
        </div>
      </fieldset>
      <p className="text-caption text-muted-foreground">{watch(($) => $.coverage)}</p>
      {!available && <p role="status">{t(($) => $.watch.unavailable)}</p>}
      {save.isError && <p role="alert" className="text-destructive">{t(($) => $.watch.error)}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>{common(($) => $.cancel)}</Button>
        <Button type="submit" disabled={save.isPending || !names.length || names.length > 32}>
          {available ? common(($) => $.save) : t(($) => $.watch.off)}
        </Button>
      </div>
    </form>
  );
}
