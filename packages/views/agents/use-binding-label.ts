import { runtimeDisplayLabel } from "@multica/core/runtimes";
import type { Agent, AgentRuntime } from "@multica/core/types";
import { useT } from "../i18n";
import { personalComputer } from "./definition-bindings";

export function useBindingLabel() {
  const { t } = useT("squads");
  return (worker: Agent | null | undefined, runtime: AgentRuntime | undefined, loaded: boolean, prefix = t(($) => $.binding.shared)) => {
    if (!loaded && worker?.runtime_id && !runtime) return { status: "", label: prefix };
    const state = personalComputer(worker, runtime);
    const status = t(($) => $.binding[state]);
    const computer = runtime && (state === "bound" || state === "offline") ? runtimeDisplayLabel(runtime) : null;
    return { status, label: [prefix, status, computer].filter(Boolean).join(" · ") };
  };
}
