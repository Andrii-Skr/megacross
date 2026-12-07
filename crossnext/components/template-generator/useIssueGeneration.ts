"use client";

import type { IssueGenerationRequest, IssuePhotoPlacementConflict } from "@megacross/cross-format/issue-templates";
import { useEffect, useState } from "react";
import type { GenerationJob, GenerationResult } from "./types";

export const GENERATOR_API = "/api/template-generator";

export type IssueJob = Omit<GenerationJob, "parameters"> & {
  kind: "issue";
  updatedAt?: string;
  parameters: IssueGenerationRequest;
  pages: {
    pageKey: string;
    pageFrom: number;
    pageTo: number;
    status: "queued" | "running" | "completed" | "failed" | "cancelled" | "skipped";
    attempts: number;
    error: string | null;
  }[];
};

export type IssueResult = GenerationResult & { pageKey: string; pageFrom: number; pageTo: number; source: boolean };

export type IssueRequestProblem = {
  pageKey?: string;
  code: string;
  message?: string;
} & Partial<IssuePhotoPlacementConflict>;

export class IssueRequestError extends Error {
  constructor(
    message: string,
    readonly problems: IssueRequestProblem[],
  ) {
    super(message);
  }
}

function isIssueRequestProblem(value: unknown): value is IssueRequestProblem {
  if (typeof value !== "object" || value === null || !("code" in value) || typeof value.code !== "string") {
    return false;
  }
  return (
    (!("pageKey" in value) || typeof value.pageKey === "string") &&
    (!("message" in value) || typeof value.message === "string")
  );
}

export async function apiJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${GENERATOR_API}${path}`, options);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const problems = Array.isArray(payload?.problems) ? payload.problems.filter(isIssueRequestProblem) : [];
    throw new IssueRequestError(payload?.message ?? payload?.error ?? String(response.status), problems);
  }
  return payload as T;
}

export const jsonRequest = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export function jobIsActive(job: IssueJob | null): boolean {
  return job?.status === "queued" || job?.status === "running";
}

export function useIssueGeneration() {
  const [latest, setLatest] = useState<IssueJob | null>(null);
  const [job, setJob] = useState<IssueJob | null>(null);
  const [results, setResults] = useState<IssueResult[]>([]);
  const [resultsError, setResultsError] = useState<string>();
  const jobId = job?.id;
  const acceptedCount = job?.acceptedCount;
  const active = jobIsActive(job);

  useEffect(() => {
    const controller = new AbortController();
    void apiJson<IssueJob | null>("/issue-jobs", { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setLatest((current) => current ?? value);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!jobId || !active) return;
    const controller = new AbortController();
    const path = `/jobs/${jobId}`;
    const stream = new EventSource(`${GENERATOR_API}${path}/events`);
    let fallback: number | undefined;
    let latestUpdate: string | undefined;
    const stopFallback = () => {
      window.clearInterval(fallback);
      fallback = undefined;
    };
    const update = (next: IssueJob) => {
      if (controller.signal.aborted || next.id !== jobId) return;
      if (next.updatedAt && latestUpdate && next.updatedAt < latestUpdate) return;
      latestUpdate = next.updatedAt;
      setJob((current) => (current?.id === jobId && jobIsActive(current) ? next : current));
      setLatest((current) => (current?.id === jobId ? next : current));
      if (!jobIsActive(next)) {
        stream.close();
        stopFallback();
      }
    };
    stream.onmessage = (event) => {
      stopFallback();
      update(JSON.parse(event.data) as IssueJob);
    };
    stream.onerror = () => {
      if (fallback !== undefined || controller.signal.aborted) return;
      const poll = () =>
        void apiJson<IssueJob>(path, { signal: controller.signal })
          .then(update)
          .catch(() => undefined);
      poll();
      fallback = window.setInterval(poll, 4000);
    };
    return () => {
      controller.abort();
      stopFallback();
      stream.close();
    };
  }, [active, jobId]);

  useEffect(() => {
    if (!jobId || !acceptedCount) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const path = `/jobs/${jobId}/results?pageSize=50`;
    type Batch = { items: IssueResult[]; total: number };
    async function load() {
      const first = await apiJson<Batch>(`${path}&page=1`, options);
      const remaining = await Promise.all(
        Array.from({ length: Math.max(0, Math.ceil(first.total / 50) - 1) }, (_, index) =>
          apiJson<Batch>(`${path}&page=${index + 2}`, options),
        ),
      );
      if (controller.signal.aborted) return;
      setResults([first, ...remaining].flatMap(({ items }) => items));
      setResultsError(undefined);
    }
    void load().catch((error) => {
      if (!controller.signal.aborted) setResultsError(String(error.message));
    });
    return () => controller.abort();
  }, [acceptedCount, jobId]);

  function open(next: IssueJob | null) {
    setResultsError(undefined);
    setJob(next);
    if (next) setLatest(next);
    if (next?.id !== jobId) setResults([]);
  }

  return { active, latest, job, open, results, resultsError };
}
