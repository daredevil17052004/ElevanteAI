import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NotFoundError, ValidationError } from "../lib/errors.js";
import {
  BenchmarkRunRecord,
  CloseReportResult,
  EvaluatedVarianceLine,
  MarketplaceJobRecord,
  VarianceRule,
} from "../types/close.js";
import {
  DEFAULT_VARIANCE_RULE,
  evaluateVarianceRow,
  parseBudgetActualCsv,
  summarizeVarianceLines,
} from "./varianceEngine.js";
import {
  analyzeReplyWithAI,
  draftOwnerOutreachWithAI,
  generateExecutiveSummaryWithAI,
} from "./veraReplyHandler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, "../../data");

function getStorePath(): string {
  if (process.env.ELEVANTE_STORE_PATH) {
    return path.resolve(process.env.ELEVANTE_STORE_PATH);
  }
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return path.join(os.tmpdir(), "elevante-close-store.json");
  }
  return path.join(DEFAULT_DATA_DIR, "marketplace-close-store.json");
}

export const MONTH_END_AGENT_ID = "month-end-close-assistant";
export const DEMO_USER_ID = "controller-demo-user";

interface StoreShape {
  jobs: MarketplaceJobRecord[];
  benchmarks: BenchmarkRunRecord[];
}

function ensureStoreFile(): StoreShape {
  const storePath = getStorePath();
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(storePath)) {
    const empty: StoreShape = { jobs: [], benchmarks: [] };
    fs.writeFileSync(storePath, JSON.stringify(empty, null, 2), "utf8");
    return empty;
  }
  try {
    const raw = fs.readFileSync(storePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreShape>;
    return {
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      benchmarks: Array.isArray(parsed.benchmarks) ? parsed.benchmarks : [],
    };
  } catch {
    return { jobs: [], benchmarks: [] };
  }
}

function writeStore(store: StoreShape): void {
  const storePath = getStorePath();
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2), "utf8");
}

async function tryForwardJobTelemetry(job: MarketplaceJobRecord): Promise<boolean> {
  const marketplaceUrl = process.env.MARKETPLACE_BACKEND_URL?.trim();
  if (!marketplaceUrl) {
    return false;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${marketplaceUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export function listCloseJobs(): MarketplaceJobRecord[] {
  const store = ensureStoreFile();
  return [...store.jobs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export function getCloseJob(jobId: string): MarketplaceJobRecord {
  const store = ensureStoreFile();
  const job = store.jobs.find((j) => j.id === jobId);
  if (!job) {
    throw new NotFoundError("Close job");
  }
  return job;
}

export async function runMarketplaceCloseJob(params: {
  caseId?: string | null;
  caseTitle: string;
  periodLabel: string;
  csvText: string;
  rule?: Partial<VarianceRule>;
  initialReplies?: Record<string, string>;
}): Promise<MarketplaceJobRecord> {
  const startMs = Date.now();
  const rule: VarianceRule = {
    minAbsoluteVariance:
      params.rule?.minAbsoluteVariance ?? DEFAULT_VARIANCE_RULE.minAbsoluteVariance,
    minPercentVariance:
      params.rule?.minPercentVariance ?? DEFAULT_VARIANCE_RULE.minPercentVariance,
    operator: params.rule?.operator ?? DEFAULT_VARIANCE_RULE.operator,
  };

  if (rule.minAbsoluteVariance < 0 || rule.minPercentVariance < 0) {
    throw new ValidationError("Variance thresholds must be non-negative.");
  }

  const jobId = randomUUID();
  const createdAt = new Date().toISOString();

  // Create job in Marketplace `pending` -> `processing` lifecycle
  const job: MarketplaceJobRecord = {
    id: jobId,
    userId: DEMO_USER_ID,
    agentId: MONTH_END_AGENT_ID,
    agentName: "Elevante Month-End Close Assistant",
    marketplaceForwarded: false,
    status: "processing",
    inputPayload: {
      caseId: params.caseId ?? null,
      caseTitle: params.caseTitle,
      periodLabel: params.periodLabel,
      csvText: params.csvText,
      rule,
    },
    outputResult: null,
    errorMessage: null,
    createdAt,
    completedAt: null,
    durationMs: null,
  };

  try {
    const rows = parseBudgetActualCsv(params.csvText);
    const lines: EvaluatedVarianceLine[] = await Promise.all(
      rows.map(async (row) => {
        const evaluated = evaluateVarianceRow(row, rule);
        const outreach = await draftOwnerOutreachWithAI(
          evaluated,
          params.periodLabel
        );
        const rawReply = params.initialReplies?.[row.id] ?? "";
        const replyResult = await analyzeReplyWithAI(evaluated, rawReply);

        return {
          ...evaluated,
          outreachSubject: outreach.subject,
          outreachDraft: outreach.body,
          simulatedReply: replyResult.analysis.cleanedReply,
          replyReceivedAt: replyResult.analysis.cleanedReply
            ? new Date().toISOString()
            : null,
          replyStatus: evaluated.flagged
            ? replyResult.analysis.replyStatus
            : "explained",
          replyTriageNote: evaluated.flagged
            ? replyResult.analysis.triageNote
            : "Within variance threshold — no owner outreach required.",
          replyClassification: evaluated.flagged
            ? replyResult.analysis.classification
            : "Within Rule",
          generatedCommentary: replyResult.commentary,
          controllerCommentary: replyResult.commentary,
          wasEditedByController: false,
          aiEngine:
            replyResult.engine !== "rule_fallback"
              ? replyResult.engine
              : outreach.engine,
          aiModel: replyResult.model ?? outreach.model,
          lineReviewStatus: "pending",
          lineApprovedBy: null,
          lineApprovedAt: null,
          lineReviewNote: "",
        };
      })
    );

    const summary = summarizeVarianceLines(lines);
    const execSummary = await generateExecutiveSummaryWithAI({
      caseTitle: params.caseTitle,
      periodLabel: params.periodLabel,
      totalBudget: summary.totalBudget,
      totalActual: summary.totalActual,
      netVariance: summary.netVariance,
      netVariancePct: summary.netVariancePct,
      lines,
    });

    const outputResult: CloseReportResult = {
      caseId: params.caseId ?? null,
      caseTitle: params.caseTitle,
      periodLabel: params.periodLabel,
      rule,
      summary,
      executiveSummary: execSummary.summary,
      aiStatus: {
        engine: execSummary.engine,
        model: execSummary.model,
        note: execSummary.note,
      },
      lines,
      approval: {
        status: "draft",
        controllerName: "",
        reviewedAt: null,
        approvedBy: null,
        approvedAt: null,
        reviewNotes: "",
        correctionsCount: 0,
        history: [],
      },
    };

    job.marketplaceForwarded = await tryForwardJobTelemetry(job);
    job.status = "completed";
    job.outputResult = outputResult;
    job.completedAt = new Date().toISOString();
    job.durationMs = Math.max(1, Date.now() - startMs);
  } catch (err) {
    job.status = "failed";
    job.errorMessage = err instanceof Error ? err.message : "Job execution failed";
    job.completedAt = new Date().toISOString();
    job.durationMs = Math.max(1, Date.now() - startMs);
    throw err;
  }

  const store = ensureStoreFile();
  store.jobs.push(job);
  writeStore(store);

  return job;
}

function findOrRehydrateJob(
  store: StoreShape,
  jobId: string,
  jobSnapshot?: MarketplaceJobRecord
): { idx: number; job: MarketplaceJobRecord } {
  const existingIdx = store.jobs.findIndex((j) => j.id === jobId);
  if (existingIdx !== -1) {
    if (jobSnapshot && jobSnapshot.id === jobId) {
      const existing = store.jobs[existingIdx];
      const snapHistory = jobSnapshot.outputResult?.approval.history.length ?? 0;
      const existingHistory = existing.outputResult?.approval.history.length ?? 0;
      const snapReplies =
        jobSnapshot.outputResult?.lines.filter((l) => Boolean(l.replyReceivedAt)).length ?? 0;
      const existingReplies =
        existing.outputResult?.lines.filter((l) => Boolean(l.replyReceivedAt)).length ?? 0;

      if (snapHistory > existingHistory || snapReplies > existingReplies) {
        store.jobs[existingIdx] = jobSnapshot;
        return { idx: existingIdx, job: jobSnapshot };
      }
    }
    return { idx: existingIdx, job: store.jobs[existingIdx] };
  }
  if (jobSnapshot && jobSnapshot.id === jobId) {
    store.jobs.push(jobSnapshot);
    return { idx: store.jobs.length - 1, job: jobSnapshot };
  }
  throw new NotFoundError("Close job");
}

export async function applyOwnerRepliesToJob(
  jobId: string,
  replies: Record<string, string>,
  jobSnapshot?: MarketplaceJobRecord
): Promise<MarketplaceJobRecord> {
  const store = ensureStoreFile();
  const { idx, job } = findOrRehydrateJob(store, jobId, jobSnapshot);
  if (!job.outputResult) {
    throw new ValidationError("Close job has no output report.");
  }

  const now = new Date().toISOString();
  let lastFallbackNote: string | null = null;

  const updatedLines = await Promise.all(
    job.outputResult.lines.map(async (line) => {
      if (!(line.id in replies)) {
        return line;
      }

      const rawReply = replies[line.id] ?? "";
      const replyResult = await analyzeReplyWithAI(line, rawReply);
      if (replyResult.fallbackReason) {
        lastFallbackNote = replyResult.fallbackReason;
      }

      return {
        ...line,
        simulatedReply: replyResult.analysis.cleanedReply,
        replyReceivedAt: replyResult.analysis.cleanedReply ? now : null,
        replyStatus: line.flagged
          ? replyResult.analysis.replyStatus
          : "explained",
        replyTriageNote: line.flagged
          ? replyResult.analysis.triageNote
          : "Within variance threshold — no owner outreach required.",
        replyClassification: line.flagged
          ? replyResult.analysis.classification
          : "Within Rule",
        generatedCommentary: replyResult.commentary,
        controllerCommentary: line.wasEditedByController
          ? line.controllerCommentary
          : replyResult.commentary,
        aiEngine: replyResult.engine,
        aiModel: replyResult.model,
        lineReviewStatus: "pending" as const,
        lineApprovedBy: null,
        lineApprovedAt: null,
      };
    })
  );

  job.outputResult.lines = updatedLines;
  job.outputResult.summary = summarizeVarianceLines(updatedLines);

  const execSummary = await generateExecutiveSummaryWithAI({
    caseTitle: job.outputResult.caseTitle,
    periodLabel: job.outputResult.periodLabel,
    totalBudget: job.outputResult.summary.totalBudget,
    totalActual: job.outputResult.summary.totalActual,
    netVariance: job.outputResult.summary.netVariance,
    netVariancePct: job.outputResult.summary.netVariancePct,
    lines: updatedLines,
  });

  job.outputResult.executiveSummary = execSummary.summary;
  job.outputResult.aiStatus = {
    engine: execSummary.engine,
    model: execSummary.model,
    note: lastFallbackNote ?? execSummary.note,
  };

  // If previously approved and an underlying reply changed, reset to draft for re-approval
  if (job.outputResult.approval.status === "approved") {
    job.outputResult.approval.status = "draft";
    job.outputResult.approval.approvedBy = null;
    job.outputResult.approval.approvedAt = null;
  }

  store.jobs[idx] = job;
  writeStore(store);
  return job;
}

export function reviewCloseJob(
  jobId: string,
  params: {
    action: "edit" | "approve" | "send_back";
    controllerName: string;
    reviewNotes?: string;
    lineEdits?: Record<string, string>;
    targetLineId?: string;
    jobSnapshot?: MarketplaceJobRecord;
  }
): MarketplaceJobRecord {
  const store = ensureStoreFile();
  const { idx, job } = findOrRehydrateJob(store, jobId, params.jobSnapshot);
  if (!job.outputResult) {
    throw new ValidationError("Close job has no output report.");
  }

  const actor = params.controllerName.trim();
  if (!actor) {
    throw new ValidationError("Controller name is required for review actions.");
  }

  const now = new Date().toISOString();
  let newlyEditedCount = 0;

  if (params.lineEdits) {
    job.outputResult.lines = job.outputResult.lines.map((line) => {
      if (!(line.id in params.lineEdits!)) {
        return line;
      }
      const nextText = (params.lineEdits![line.id] ?? "").trim();
      const changed = nextText !== line.controllerCommentary;
      const isDifferentFromGenerated = nextText !== line.generatedCommentary;

      if (changed && !line.wasEditedByController && isDifferentFromGenerated) {
        newlyEditedCount += 1;
      }

      return {
        ...line,
        controllerCommentary: nextText || line.generatedCommentary,
        wasEditedByController: isDifferentFromGenerated,
      };
    });
  }

  const totalEditedLines = job.outputResult.lines.filter(
    (l) => l.wasEditedByController
  ).length;
  job.outputResult.approval.correctionsCount = Math.max(
    job.outputResult.approval.correctionsCount + newlyEditedCount,
    totalEditedLines
  );

  job.outputResult.approval.controllerName = actor;
  job.outputResult.approval.reviewedAt = now;

  if (params.targetLineId) {
    const targetIdx = job.outputResult.lines.findIndex(
      (l) => l.id === params.targetLineId
    );
    if (targetIdx === -1) {
      throw new NotFoundError("Line item");
    }

    const lineNote = params.reviewNotes?.trim() ?? "";
    if (params.action === "send_back" && !lineNote) {
      throw new ValidationError(
        "Please include a note explaining why this item is being sent back."
      );
    }

    const target = job.outputResult.lines[targetIdx];
    if (params.action === "approve") {
      job.outputResult.lines[targetIdx] = {
        ...target,
        lineReviewStatus: "approved",
        lineApprovedBy: actor,
        lineApprovedAt: now,
        lineReviewNote: lineNote,
      };
    } else if (params.action === "send_back") {
      job.outputResult.lines[targetIdx] = {
        ...target,
        lineReviewStatus: "sent_back",
        lineApprovedBy: null,
        lineApprovedAt: null,
        lineReviewNote: lineNote,
      };
    }

    const flaggedOrAll = job.outputResult.lines.some((l) => l.flagged)
      ? job.outputResult.lines.filter((l) => l.flagged)
      : job.outputResult.lines;

    if (job.outputResult.lines.some((l) => l.lineReviewStatus === "sent_back")) {
      job.outputResult.approval.status = "sent_back";
      job.outputResult.approval.approvedBy = null;
      job.outputResult.approval.approvedAt = null;
    } else if (
      flaggedOrAll.every((l) => l.lineReviewStatus === "approved")
    ) {
      job.outputResult.approval.status = "approved";
      job.outputResult.approval.approvedBy = actor;
      job.outputResult.approval.approvedAt = now;
    } else {
      job.outputResult.approval.status = "draft";
      job.outputResult.approval.approvedBy = null;
      job.outputResult.approval.approvedAt = null;
    }

    job.outputResult.approval.history.push({
      action: params.action,
      actor,
      timestamp: now,
      note: `[${target.costCentre} · ${target.category}]${
        lineNote ? ` ${lineNote}` : ""
      }`,
    });
  } else {
    if (params.reviewNotes !== undefined) {
      job.outputResult.approval.reviewNotes = params.reviewNotes.trim();
    }

    if (params.action === "approve") {
      job.outputResult.lines = job.outputResult.lines.map((line) => ({
        ...line,
        lineReviewStatus: "approved",
        lineApprovedBy: line.lineApprovedBy ?? actor,
        lineApprovedAt: line.lineApprovedAt ?? now,
      }));
      job.outputResult.approval.status = "approved";
      job.outputResult.approval.approvedBy = actor;
      job.outputResult.approval.approvedAt = now;
    } else if (params.action === "send_back") {
      if (!job.outputResult.approval.reviewNotes) {
        throw new ValidationError(
          "Please include a review note explaining why the draft is being sent back."
        );
      }
      job.outputResult.approval.status = "sent_back";
      job.outputResult.approval.approvedBy = null;
      job.outputResult.approval.approvedAt = null;
    } else if (params.action === "edit") {
      if (job.outputResult.approval.status === "approved") {
        job.outputResult.approval.status = "draft";
        job.outputResult.approval.approvedBy = null;
        job.outputResult.approval.approvedAt = null;
      }
    }

    job.outputResult.approval.history.push({
      action: params.action,
      actor,
      timestamp: now,
      note: params.reviewNotes?.trim() || undefined,
    });
  }

  store.jobs[idx] = job;
  writeStore(store);
  return job;
}

export function listBenchmarks(): BenchmarkRunRecord[] {
  const store = ensureStoreFile();
  return store.benchmarks;
}

export function saveBenchmarkRun(record: BenchmarkRunRecord): BenchmarkRunRecord[] {
  const store = ensureStoreFile();
  const idx = store.benchmarks.findIndex((b) => b.caseId === record.caseId);
  if (idx >= 0) {
    store.benchmarks[idx] = record;
  } else {
    store.benchmarks.push(record);
  }
  writeStore(store);
  return store.benchmarks;
}

export function resetAllDataForTesting(): void {
  writeStore({ jobs: [], benchmarks: [] });
}
