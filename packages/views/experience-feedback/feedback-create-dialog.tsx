"use client";

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { toast } from "sonner";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { FeedbackSceneSelect } from "./feedback-scene-select";
import { FeedbackRichTextField } from "./feedback-rich-text-field";

export function FeedbackCreateDialog({
  open,
  onOpenChange,
  workspaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
}) {
  const queryClient = useQueryClient();
  const { groups: sceneGroups, defaultSceneKey } = useFeedbackSceneCatalog();
  const [typeKey, setTypeKey] = useState("problem");
  const [sceneKey, setSceneKey] = useState(defaultSceneKey);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  useEffect(() => {
    if (open) {
      setSceneKey(defaultSceneKey);
    }
  }, [open, defaultSceneKey]);

  const createMutation = useMutation({
    mutationFn: () =>
      api.createExperienceFeedback(workspaceId, {
        type_key: typeKey,
        title: title.trim(),
        body: body.trim(),
        scene_key: sceneKey,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: experienceFeedbackKeys.all(workspaceId) });
      toast.success("反馈已提交");
      onOpenChange(false);
      setTitle("");
      setBody("");
    },
    onError: () => toast.error("提交失败"),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92vh,46.5rem)] flex-col sm:max-w-lg">
        <DialogHeader className="-mx-4 -mt-4 shrink-0 border-b border-border px-4 pb-3 pt-4">
          <DialogTitle>新建反馈</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-type">类型</Label>
            <Select
              items={[
                { value: "problem", label: "问题单" },
                { value: "optimization", label: "优化单" },
                { value: "requirement", label: "需求单" },
              ]}
              value={typeKey}
              onValueChange={(v) => v && setTypeKey(v)}
            >
              <SelectTrigger id="feedback-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="problem">问题单</SelectItem>
                <SelectItem value="optimization">优化单</SelectItem>
                <SelectItem value="requirement">需求单</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-scene">场景</Label>
            <FeedbackSceneSelect
              id="feedback-scene"
              groups={sceneGroups}
              value={sceneKey}
              onValueChange={setSceneKey}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-title">标题</Label>
            <Input
              id="feedback-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={500}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-body">说明</Label>
            <FeedbackRichTextField
              id="feedback-body"
              value={body}
              onChange={setBody}
              rows={6}
            />
          </div>
        </div>
        <DialogFooter className="px-4 py-2.5 sm:items-center">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={!title.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            提交
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}