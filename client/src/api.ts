import {
  BenchmarkRunRecord,
  MarketplaceJobRecord,
  VarianceRule,
} from "./types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function createCloseJob(payload: {
  caseId?: string | null;
  caseTitle?: string;
  periodLabel?: string;
  csvText: string;
  rule?: Partial<VarianceRule>;
}): Promise<MarketplaceJobRecord> {
  const data = await requestJson<{ job: MarketplaceJobRecord }>("/api/jobs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.job;
}

export async function submitOwnerReplies(
  jobId: string,
  replies: Record<string, string>,
  jobSnapshot?: MarketplaceJobRecord
): Promise<MarketplaceJobRecord> {
  const data = await requestJson<{ job: MarketplaceJobRecord }>(
    `/api/jobs/${jobId}/replies`,
    {
      method: "POST",
      body: JSON.stringify({ replies, jobSnapshot }),
    }
  );
  return data.job;
}

export async function submitControllerReview(
  jobId: string,
  payload: {
    action: "edit" | "approve" | "send_back";
    controllerName: string;
    reviewNotes?: string;
    lineEdits?: Record<string, string>;
    targetLineId?: string;
    jobSnapshot?: MarketplaceJobRecord;
  }
): Promise<MarketplaceJobRecord> {
  const data = await requestJson<{ job: MarketplaceJobRecord }>(
    `/api/jobs/${jobId}/review`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return data.job;
}

export async function fetchBenchmarks(): Promise<BenchmarkRunRecord[]> {
  const data = await requestJson<{ benchmarks: BenchmarkRunRecord[] }>(
    "/api/benchmarks"
  );
  return data.benchmarks;
}

export async function saveBenchmark(
  record: Omit<BenchmarkRunRecord, "recordedAt">
): Promise<BenchmarkRunRecord[]> {
  const data = await requestJson<{ benchmarks: BenchmarkRunRecord[] }>(
    "/api/benchmarks",
    {
      method: "POST",
      body: JSON.stringify(record),
    }
  );
  return data.benchmarks;
}

export async function downloadApprovedCsv(job: MarketplaceJobRecord): Promise<void> {
  const res = await fetch(`/api/jobs/${job.id}/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobSnapshot: job }),
  });

  if (!res.ok) {
    let message = `Export failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const slug = (job.outputResult?.caseId || job.outputResult?.caseTitle || "close-report")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const filename = match?.[1] || `month-end-close-${slug}-${job.id.slice(0, 8)}.csv`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadApprovedPdf(job: MarketplaceJobRecord): Promise<void> {
  const res = await fetch(`/api/jobs/${job.id}/export-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobSnapshot: job }),
  });

  if (!res.ok) {
    let message = `PDF export failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const slug = (job.outputResult?.caseId || job.outputResult?.caseTitle || "close-report")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const filename = match?.[1] || `month-end-close-${slug}-${job.id.slice(0, 8)}.pdf`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
