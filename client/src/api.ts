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
  replies: Record<string, string>
): Promise<MarketplaceJobRecord> {
  const data = await requestJson<{ job: MarketplaceJobRecord }>(
    `/api/jobs/${jobId}/replies`,
    {
      method: "POST",
      body: JSON.stringify({ replies }),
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

export function getExportCsvUrl(jobId: string): string {
  return `/api/jobs/${jobId}/export`;
}
