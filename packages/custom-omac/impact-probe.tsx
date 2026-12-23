"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LoaderCircle, Search } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import type { OmacBridge } from "./bridge-client";
import type { RepoProbeResult } from "./model";
import { OMAC_COPY } from "./copy";

interface ImpactProbeProps {
  bridge: OmacBridge;
  defaultTerms?: string;
  disabled?: boolean;
}

function parseTerms(value: string): string[] {
  return value
    .split(/[,，\s]+/)
    .map((term) => term.trim())
    .filter(Boolean);
}

export function ImpactProbe({ bridge, defaultTerms = "", disabled = false }: ImpactProbeProps) {
  const [input, setInput] = useState(defaultTerms);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RepoProbeResult | null>(null);

  useEffect(() => {
    if (!defaultTerms) return;
    setInput((current) => (current.trim() ? current : defaultTerms));
  }, [defaultTerms]);

  const run = async (event: FormEvent) => {
    event.preventDefault();
    const terms = parseTerms(input);
    if (terms.length === 0) {
      setError(OMAC_COPY.impactProbeTermsRequired);
      return;
    }
    setPending(true);
    setError(null);
    try {
      setResult(await bridge.probeRepo(terms));
    } catch (cause) {
      setError(`${OMAC_COPY.impactProbeFailed} ${cause instanceof Error ? cause.message : OMAC_COPY.unknownError}`);
    } finally {
      setPending(false);
    }
  };

  return (
    <section aria-label={OMAC_COPY.impactProbeTitle} className="mt-4 rounded-xl border bg-card p-4 shadow-sm">
      <h3 className="text-label font-semibold">{OMAC_COPY.impactProbeTitle}</h3>
      <p className="mt-1 text-caption text-muted-foreground">{OMAC_COPY.impactProbeHint}</p>
      <form className="mt-3 grid gap-2" onSubmit={(event) => void run(event)}>
        <label className="grid gap-1.5 text-label font-medium">
          <span>{OMAC_COPY.impactProbeTermsLabel}</span>
          <div className="flex gap-2">
            <Input
              aria-label={OMAC_COPY.impactProbeTermsLabel}
              value={input}
              placeholder={OMAC_COPY.impactProbeTermsPlaceholder}
              disabled={disabled || pending}
              onChange={(event) => setInput(event.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" disabled={disabled || pending} aria-busy={pending}>
              {pending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Search aria-hidden="true" />}
              {pending ? OMAC_COPY.impactProbeRunning : OMAC_COPY.impactProbeRun}
            </Button>
          </div>
        </label>
      </form>
      {error ? <p role="alert" className="mt-2 text-label text-destructive">{error}</p> : null}
      {result ? (
        <div className="mt-3 grid gap-2">
          <p className="text-caption text-muted-foreground">
            {OMAC_COPY.impactProbeSummary(result.scannedFiles, result.hits.length)}
          </p>
          {result.services.length > 0 ? (
            <p className="text-caption text-muted-foreground">
              {OMAC_COPY.impactProbeServices(result.services)}
            </p>
          ) : null}
          {result.truncated ? (
            <p className="text-caption text-warning">{OMAC_COPY.impactProbeTruncated}</p>
          ) : null}
          {result.hits.length === 0 ? (
            <p className="text-caption text-muted-foreground">{OMAC_COPY.impactProbeEmpty}</p>
          ) : (
            <ul className="grid gap-2">
              {result.hits.map((hit) => (
                <li key={hit.path} className="rounded-lg border bg-background p-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 break-all font-mono text-caption">{hit.path}</span>
                    <Badge variant="outline">{hit.score}</Badge>
                  </div>
                  <ul className="mt-1 grid gap-0.5">
                    {hit.matches.map((match) => (
                      <li key={`${match.line}-${match.text}`} className="break-words font-mono text-caption text-muted-foreground">
                        {OMAC_COPY.impactProbeMatch(match.line, match.text)}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
