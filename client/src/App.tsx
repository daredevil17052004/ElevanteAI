import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Lock,
  Mail,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Timer,
  Upload,
} from "lucide-react";
import {
  createCloseJob,
  downloadApprovedCsv,
  downloadApprovedPdf,
  fetchBenchmarks,
  saveBenchmark,
  submitControllerReview,
  submitOwnerReplies,
} from "./api";
import {
  BenchmarkRunRecord,
  EvaluatedVarianceLine,
  MarketplaceJobRecord,
} from "./types";

type WizardStep = 1 | 2 | 3 | 4;

const STEPS: Array<{ id: WizardStep; label: string; subtitle: string }> = [
  { id: 1, label: "1. Upload & Rules", subtitle: "CSV & variance flagging" },
  { id: 2, label: "2. Owner Replies", subtitle: "Outreach & triage" },
  { id: 3, label: "3. Review & Approve", subtitle: "Controller gate" },
  { id: 4, label: "4. Export & Impact", subtitle: "CSV & benchmark" },
];

function formatINR(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 0,
  }).format(abs);
  return amount < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

function formatSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  if (clamped > 0 && clamped < 10) {
    return `${clamped.toFixed(1)}s`;
  }
  const rounded = Math.round(clamped);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "medium",
  });
}

export default function App() {
  const [currentStep, setCurrentStep] = useState<WizardStep>(1);

  const [caseTitle, setCaseTitle] = useState<string>("");
  const [periodLabel, setPeriodLabel] = useState<string>("Dec 2026");
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [minAbsVar, setMinAbsVar] = useState<number>(10000);
  const [minPctVar, setMinPctVar] = useState<number>(10);
  const [ruleOperator, setRuleOperator] = useState<"or" | "and">("or");
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const [job, setJob] = useState<MarketplaceJobRecord | null>(null);
  const [benchmarks, setBenchmarks] = useState<BenchmarkRunRecord[]>([]);

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [commentaryEdits, setCommentaryEdits] = useState<Record<string, string>>({});
  const [lineReviewNotes, setLineReviewNotes] = useState<Record<string, string>>({});
  const [controllerName, setControllerName] = useState<string>("");
  const [controllerNameError, setControllerNameError] = useState<boolean>(false);
  const [reviewNotes, setReviewNotes] = useState<string>("");

  const [showAllLinesInReview, setShowAllLinesInReview] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Live assisted run timer (includes active working time + review time)
  const [runElapsedSec, setRunElapsedSec] = useState<number>(0);
  const [reviewElapsedSec, setReviewElapsedSec] = useState<number>(0);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  // Manual baseline helper timer
  const [manualTimerRunning, setManualTimerRunning] = useState<boolean>(false);
  const [manualElapsedSec, setManualElapsedSec] = useState<number>(0);
  const [manualCorrectionsInput, setManualCorrectionsInput] = useState<number>(1);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const controllerNameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetchBenchmarks()
      .then(setBenchmarks)
      .catch(() => {
        // non-blocking on startup
      });
  }, []);

  useEffect(() => {
    if (!timerRunning) return;
    const handle = window.setInterval(() => {
      setRunElapsedSec((prev) => prev + 1);
      if (currentStep === 3) {
        setReviewElapsedSec((prev) => prev + 1);
      }
    }, 1000);
    return () => window.clearInterval(handle);
  }, [timerRunning, currentStep]);

  useEffect(() => {
    if (!manualTimerRunning) return;
    const handle = window.setInterval(() => {
      setManualElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(handle);
  }, [manualTimerRunning]);

  function syncDraftStateFromJob(nextJob: MarketplaceJobRecord) {
    setJob(nextJob);
    const result = nextJob.outputResult;
    if (!result) return;

    const nextReplies: Record<string, string> = {};
    const nextEdits: Record<string, string> = {};
    const nextLineNotes: Record<string, string> = {};
    for (const line of result.lines) {
      nextReplies[line.id] = line.simulatedReply;
      nextEdits[line.id] = line.controllerCommentary;
      nextLineNotes[line.id] = line.lineReviewNote ?? "";
    }
    setReplyDrafts(nextReplies);
    setCommentaryEdits(nextEdits);
    setLineReviewNotes(nextLineNotes);
    setControllerName(result.approval.controllerName || "");
    setReviewNotes(result.approval.reviewNotes || "");
  }

  async function processUploadedFile(file: File) {
    setLoading(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const csvText = await file.text();
      const inferredTitle =
        caseTitle.trim() || file.name.replace(/\.csv$/i, "").replace(/[-_]+/g, " ");
      const created = await createCloseJob({
        caseId: file.name.replace(/\.csv$/i, "").toLowerCase(),
        caseTitle: inferredTitle,
        periodLabel: periodLabel.trim() || "Dec 2026",
        csvText,
        rule: {
          minAbsoluteVariance: minAbsVar,
          minPercentVariance: minPctVar,
          operator: ruleOperator,
        },
      });
      setUploadedFileName(file.name);
      if (!caseTitle.trim()) {
        setCaseTitle(inferredTitle);
      }
      syncDraftStateFromJob(created);
      setRunElapsedSec(0);
      setReviewElapsedSec(0);
      setTimerRunning(true);
      setStatusBanner(
        `Uploaded "${file.name}" (${created.outputResult?.summary.totalLines ?? 0} lines parsed, ${
          created.outputResult?.summary.flaggedCount ?? 0
        } variances flagged).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "CSV upload failed");
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleFileInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      await processUploadedFile(file);
    }
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processUploadedFile(file);
    }
  }

  async function handleRecalculateRule() {
    if (!job) return;
    setLoading(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const created = await createCloseJob({
        caseId: job.inputPayload.caseId,
        caseTitle: caseTitle.trim() || job.inputPayload.caseTitle,
        periodLabel: periodLabel.trim() || job.inputPayload.periodLabel,
        csvText: job.inputPayload.csvText,
        rule: {
          minAbsoluteVariance: minAbsVar,
          minPercentVariance: minPctVar,
          operator: ruleOperator,
        },
      });
      const hasTypedReplies = Object.values(replyDrafts).some(
        (v) => v.trim().length > 0
      );
      const updated = hasTypedReplies
        ? await submitOwnerReplies(created.id, replyDrafts, created)
        : created;
      syncDraftStateFromJob(updated);
      setStatusBanner(
        `Variance rule updated (|₹| ≥ ${formatINR(minAbsVar)} ${ruleOperator.toUpperCase()} |%| ≥ ${minPctVar}%) — ${
          updated.outputResult?.summary.flaggedCount ?? 0
        } of ${updated.outputResult?.summary.totalLines ?? 0} lines flagged.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to apply rule");
    } finally {
      setLoading(false);
    }
  }

  async function handleApplyReplies(customMap?: Record<string, string>) {
    if (!job) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const payload = customMap ?? replyDrafts;
      const updated = await submitOwnerReplies(job.id, payload, job);
      syncDraftStateFromJob(updated);
      setStatusBanner("Owner replies processed and grounded commentary updated.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to process replies");
    } finally {
      setLoading(false);
    }
  }

  async function handleControllerAction(
    action: "edit" | "approve" | "send_back",
    targetLine?: EvaluatedVarianceLine
  ) {
    if (!job) return;

    const trimmedController = controllerName.trim();
    if (!trimmedController) {
      setControllerNameError(true);
      setErrorMsg(
        "Please enter your Controller Name in the right-hand panel before approving, editing, or sending back."
      );
      controllerNameRef.current?.focus();
      return;
    }

    const noteForAction = targetLine
      ? (lineReviewNotes[targetLine.id] ?? "").trim()
      : reviewNotes.trim();
    if (action === "send_back" && !noteForAction) {
      setErrorMsg(
        targetLine
          ? `Please enter a review note for ${targetLine.costCentre} before sending it back.`
          : "Please enter a Review Note explaining why the report is being sent back."
      );
      return;
    }

    setControllerNameError(false);
    setLoading(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const updated = await submitControllerReview(job.id, {
        action,
        controllerName: trimmedController,
        reviewNotes: noteForAction,
        lineEdits: targetLine
          ? { [targetLine.id]: commentaryEdits[targetLine.id] ?? targetLine.controllerCommentary }
          : commentaryEdits,
        targetLineId: targetLine?.id,
        jobSnapshot: job,
      });
      syncDraftStateFromJob(updated);
      const updatedStatus = updated.outputResult?.approval.status;
      if (targetLine) {
        if (action === "approve") {
          if (updatedStatus === "approved") {
            setTimerRunning(false);
            setStatusBanner(
              `Approved ${targetLine.category}. All flagged items are now approved — CSV export unlocked.`
            );
          } else {
            setStatusBanner(`Approved ${targetLine.costCentre} · ${targetLine.category}.`);
          }
        } else if (action === "send_back") {
          setStatusBanner(
            `Sent back ${targetLine.costCentre} · ${targetLine.category} for revision.`
          );
        } else {
          setStatusBanner(`Saved edit for ${targetLine.costCentre} · ${targetLine.category}.`);
        }
      } else if (action === "approve") {
        setTimerRunning(false);
        setStatusBanner(
          `Approved all items as ${updated.outputResult?.approval.approvedBy} at ${formatTimestamp(
            updated.outputResult?.approval.approvedAt ?? null
          )}. CSV export is now enabled.`
        );
      } else if (action === "send_back") {
        setStatusBanner(
          "Draft sent back for revision. Return to Step 2 to update replies or edit commentary."
        );
      } else {
        setStatusBanner("Controller edits saved to draft commentary.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Review action failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleRecordLiveBenchmark() {
    if (!job?.outputResult) return;
    const result = job.outputResult;
    const caseKey =
      result.caseId ??
      (uploadedFileName?.replace(/\.csv$/i, "") || `upload-${job.id.slice(0, 8)}`);
    const existing = benchmarks.find((b) => b.caseId === caseKey);

    try {
      const next = await saveBenchmark({
        caseId: caseKey,
        caseTitle: result.caseTitle,
        manualActiveSeconds:
          manualElapsedSec > 0
            ? manualElapsedSec
            : existing?.manualActiveSeconds ?? 420,
        manualCorrections:
          manualElapsedSec > 0
            ? manualCorrectionsInput
            : existing?.manualCorrections ?? 1,
        manualNotes:
          manualElapsedSec > 0
            ? "Timed manual baseline run"
            : existing?.manualNotes ?? "Manual close baseline",
        assistedActiveSeconds: Math.max(1, runElapsedSec),
        assistedReviewSeconds: Math.max(0, reviewElapsedSec),
        assistedCorrections: result.approval.correctionsCount,
        assistedNotes: `Assisted run (${result.approval.status})`,
        source: "live_user_run",
      });
      setBenchmarks(next);
      setStatusBanner("Saved live measured run into the benchmark table.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not save benchmark");
    }
  }

  async function handleExportCsv() {
    if (!job) return;
    setErrorMsg(null);
    try {
      await downloadApprovedCsv(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to export CSV");
    }
  }

  async function handleExportPdf() {
    if (!job) return;
    setErrorMsg(null);
    try {
      await downloadApprovedPdf(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to export PDF");
    }
  }

  function goToStep(step: WizardStep) {
    setErrorMsg(null);
    setStatusBanner(null);
    setCurrentStep(step);
  }

  function handleResetForNewUpload() {
    setJob(null);
    setUploadedFileName(null);
    setCaseTitle("");
    setReplyDrafts({});
    setCommentaryEdits({});
    setLineReviewNotes({});
    setReviewNotes("");
    setRunElapsedSec(0);
    setReviewElapsedSec(0);
    setTimerRunning(false);
    setErrorMsg(null);
    setStatusBanner(null);
    setCurrentStep(1);
  }

  function handleCopyOutreach(line: EvaluatedVarianceLine) {
    navigator.clipboard.writeText(`${line.outreachSubject}\n\n${line.outreachDraft}`);
    setCopiedId(line.id);
    window.setTimeout(() => setCopiedId(null), 1500);
  }

  const result = job?.outputResult ?? null;
  const flaggedLines = useMemo(
    () => result?.lines.filter((l) => l.flagged) ?? [],
    [result]
  );
  const reviewLines = useMemo(() => {
    if (!result) return [];
    return showAllLinesInReview ? result.lines : result.lines.filter((l) => l.flagged);
  }, [result, showAllLinesInReview]);
  const isApproved = result?.approval.status === "approved";
  const hasPendingRuleChanges =
    result !== null &&
    (result.rule.minAbsoluteVariance !== minAbsVar ||
      result.rule.minPercentVariance !== minPctVar ||
      result.rule.operator !== ruleOperator);

  const benchmarkTotals = useMemo(() => {
    if (benchmarks.length === 0) return null;
    const totalManualSec = benchmarks.reduce((s, b) => s + b.manualActiveSeconds, 0);
    const totalAssistedSec = benchmarks.reduce(
      (s, b) => s + b.assistedActiveSeconds,
      0
    );
    const totalReviewSec = benchmarks.reduce(
      (s, b) => s + b.assistedReviewSeconds,
      0
    );
    const manualCorrections = benchmarks.reduce(
      (s, b) => s + b.manualCorrections,
      0
    );
    const assistedCorrections = benchmarks.reduce(
      (s, b) => s + b.assistedCorrections,
      0
    );
    const pctSaved =
      totalManualSec > 0
        ? Math.round(((totalManualSec - totalAssistedSec) / totalManualSec) * 100)
        : 0;
    return {
      totalManualSec,
      totalAssistedSec,
      totalReviewSec,
      manualCorrections,
      assistedCorrections,
      pctSaved,
    };
  }, [benchmarks]);

  function canNavigateTo(step: WizardStep): boolean {
    if (step === 1) return true;
    return result !== null;
  }

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#faf9f7] text-[#141413]">
      {/* Top Bar */}
      <header className="w-full border-b border-[#e5e2dc] bg-white/95 backdrop-blur sticky top-0 z-20">
        <div className="w-full px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-[#141413] text-white flex items-center justify-center font-semibold text-sm">
              E
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight">
                  Month-End Close Assistant
                </h1>
                <span className="rounded-full bg-[#f3efff] border border-[#ddd2fe] px-2 py-0.5 text-[11px] font-medium text-[#5b21b6]">
                  Elevante Close AI
                </span>
              </div>
              <p className="text-xs text-[#64625d]">
                Variance analysis, owner commentary &amp; controller approval
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {job && (
              <div className="hidden md:flex items-center gap-1.5 rounded-full border border-[#e5e2dc] bg-[#faf9f7] px-3 py-1 text-xs text-[#52504b]">
                <Sparkles className="h-3.5 w-3.5 text-[#6d28d9]" />
                <span className="font-mono-tabular">
                  Job {job.id.slice(0, 8)} · {job.status} ({job.durationMs ?? 1}ms)
                </span>
              </div>
            )}
            <div className="flex items-center gap-1.5 rounded-full border border-[#d6d2c9] bg-white px-3 py-1 text-xs font-medium">
              <Timer className="h-3.5 w-3.5 text-[#0f766e]" />
              <span>Assisted Run:</span>
              <span className="font-mono-tabular font-semibold text-[#141413]">
                {formatSeconds(runElapsedSec)}
              </span>
              {reviewElapsedSec > 0 && (
                <span className="text-[#64625d] font-mono-tabular">
                  (incl. {formatSeconds(reviewElapsedSec)} review)
                </span>
              )}
              {job && (
                <button
                  type="button"
                  onClick={() => setTimerRunning((v) => !v)}
                  className="ml-1 text-[11px] underline text-[#5b21b6] cursor-pointer"
                >
                  {timerRunning ? "Pause" : "Resume"}
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="w-full flex-1 px-6 lg:px-8 py-5 flex flex-col gap-5">
        {/* Multi-Step Progress Stepper */}
        <nav
          aria-label="Close workflow steps"
          className="rounded-2xl border border-[#e5e2dc] bg-white p-3 shadow-xs"
        >
          <ol className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {STEPS.map((step) => {
              const unlocked = canNavigateTo(step.id);
              const isCurrent = currentStep === step.id;
              const isCompleted =
                (step.id === 1 && result !== null && currentStep > 1) ||
                (step.id === 2 &&
                  result !== null &&
                  currentStep > 2 &&
                  result.summary.pendingExplanationCount === 0) ||
                (step.id === 3 && isApproved && currentStep > 3);

              return (
                <li key={step.id}>
                  <button
                    type="button"
                    disabled={!unlocked}
                    onClick={() => unlocked && goToStep(step.id)}
                    className={`w-full text-left rounded-xl border px-3 py-2.5 transition flex items-center justify-between gap-2 ${
                      isCurrent
                        ? "border-[#141413] bg-[#141413] text-white cursor-pointer"
                        : unlocked
                          ? "border-[#e5e2dc] bg-[#faf9f7] hover:border-[#b9b4aa] cursor-pointer"
                          : "border-[#efede8] bg-[#faf9f7] text-[#9b9890] cursor-not-allowed"
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold">{step.label}</div>
                      <div
                        className={`text-[11px] ${
                          isCurrent ? "text-zinc-300" : "text-[#64625d]"
                        }`}
                      >
                        {step.subtitle}
                      </div>
                    </div>
                    {isCompleted && !isCurrent && (
                      <span className="h-5 w-5 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                        <Check className="h-3 w-3" />
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {errorMsg && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
        {statusBanner && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}

        {/* STEP 1: Upload CSV & Flag Variances */}
        {currentStep === 1 && (
          <section className="flex-1 rounded-2xl border border-[#e5e2dc] bg-white p-6 shadow-xs flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-[#6d28d9] font-medium">
                  Step 1 of 4 · Budget &amp; Actuals
                </span>
                <h2 className="text-lg font-semibold mt-0.5">
                  Import Close Spreadsheet &amp; Flag Variances
                </h2>
                <p className="text-xs text-[#64625d] mt-0.5">
                  Upload a Budget and Actuals CSV file to run variance checks.
                </p>
              </div>
              {result && (
                <button
                  type="button"
                  onClick={handleResetForNewUpload}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d2c9] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Clear &amp; Reset
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 flex-1 items-start">
              {/* Upload & Rule Panel */}
              <div className={`${result ? "xl:col-span-4" : "xl:col-span-12"} space-y-4`}>
                <div className={`grid grid-cols-1 ${result ? "" : "md:grid-cols-4"} gap-3`}>
                  <div className={result ? "" : "md:col-span-2"}>
                    <label className="block text-[11px] font-medium text-[#52504b] mb-1">
                      Close Report Title
                    </label>
                    <input
                      type="text"
                      value={caseTitle}
                      onChange={(e) => setCaseTitle(e.target.value)}
                      placeholder="Report title"
                      className="w-full rounded-lg border border-[#d6d2c9] px-3 py-2 text-xs focus:outline-none focus:border-[#141413]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#52504b] mb-1">
                      Period
                    </label>
                    <input
                      type="text"
                      value={periodLabel}
                      onChange={(e) => setPeriodLabel(e.target.value)}
                      placeholder="Reporting period"
                      className="w-full rounded-lg border border-[#d6d2c9] px-3 py-2 text-xs focus:outline-none focus:border-[#141413]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#52504b] mb-1">
                      Rule: |Var ₹| ≥ {ruleOperator.toUpperCase()} |Var %| ≥
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        value={minAbsVar}
                        onChange={(e) => setMinAbsVar(Number(e.target.value) || 0)}
                        className="w-full rounded-lg border border-[#d6d2c9] px-2.5 py-2 font-mono-tabular text-xs"
                        title="Minimum absolute variance in INR"
                      />
                      <select
                        value={ruleOperator}
                        onChange={(e) =>
                          setRuleOperator(e.target.value === "and" ? "and" : "or")
                        }
                        className="rounded-lg border border-[#d6d2c9] bg-white px-2 py-2 text-xs font-semibold uppercase"
                        title="OR flags if either threshold hits; AND requires both thresholds"
                      >
                        <option value="or">OR</option>
                        <option value="and">AND</option>
                      </select>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={minPctVar}
                        onChange={(e) => setMinPctVar(Number(e.target.value) || 0)}
                        className="w-16 rounded-lg border border-[#d6d2c9] px-2 py-2 font-mono-tabular text-xs"
                        title="Minimum variance percentage"
                      />
                      <span className="text-xs text-[#64625d]">%</span>
                    </div>
                  </div>
                </div>

                {/* Drag & Drop CSV Upload */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`rounded-2xl border-2 border-dashed ${
                    result ? "p-6" : "py-20 px-8"
                  } text-center transition cursor-pointer ${
                    isDragging
                      ? "border-[#6d28d9] bg-[#f3efff]/60"
                      : "border-[#d6d2c9] bg-[#faf9f7] hover:border-[#141413]"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    onChange={handleFileInputChange}
                  />
                  <div className="mx-auto h-11 w-11 rounded-xl bg-white border border-[#e5e2dc] flex items-center justify-center mb-3">
                    {uploadedFileName ? (
                      <FileSpreadsheet className="h-5 w-5 text-emerald-700" />
                    ) : (
                      <Upload className="h-5 w-5 text-[#141413]" />
                    )}
                  </div>
                  {uploadedFileName ? (
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#141413]">
                        Loaded: {uploadedFileName}
                      </p>
                      <p className="text-xs text-[#64625d]">
                        Click or drop another CSV file here to replace it.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#141413]">
                        Drop Budget &amp; Actuals CSV here, or click to upload
                      </p>
                      <p className="text-xs text-[#64625d]">
                        Requires Cost Centre, Category, Owner, Budget, and Actual columns.
                      </p>
                    </div>
                  )}
                </div>

                {result && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleRecalculateRule}
                    className={`w-full rounded-lg px-3 py-2 text-xs font-medium cursor-pointer transition ${
                      hasPendingRuleChanges
                        ? "bg-[#6d28d9] text-white hover:bg-[#5b21b6]"
                        : "border border-[#d6d2c9] bg-white hover:bg-[#faf9f7]"
                    }`}
                  >
                    {hasPendingRuleChanges
                      ? "Apply Updated Rule Now"
                      : "Re-run Rule on Uploaded CSV"}
                  </button>
                )}
              </div>

              {result && (
                <div className="xl:col-span-8 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      Variance Check Results — {result.caseTitle} ({result.periodLabel})
                    </h3>
                    <span className="rounded-full border border-[#e5e2dc] bg-[#faf9f7] px-2.5 py-1 text-[11px] font-mono-tabular text-[#52504b]">
                      Applied Rule: |₹| ≥ {formatINR(result.rule.minAbsoluteVariance)}{" "}
                      {(result.rule.operator ?? "or").toUpperCase()} |%| ≥{" "}
                      {result.rule.minPercentVariance}%
                    </span>
                  </div>

                  {/* KPI Strip */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                      <div className="text-[11px] text-[#64625d]">Total Budget</div>
                      <div className="text-lg font-bold font-mono-tabular mt-0.5">
                        {formatINR(result.summary.totalBudget)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                      <div className="text-[11px] text-[#64625d]">Total Actuals</div>
                      <div className="text-lg font-bold font-mono-tabular mt-0.5">
                        {formatINR(result.summary.totalActual)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                      <div className="text-[11px] text-[#64625d]">Net Variance</div>
                      <div
                        className={`text-lg font-bold font-mono-tabular mt-0.5 ${
                          result.summary.netVariance > 0
                            ? "text-rose-700"
                            : result.summary.netVariance < 0
                              ? "text-emerald-700"
                              : ""
                        }`}
                      >
                        {result.summary.netVariance > 0 ? "+" : ""}
                        {formatINR(result.summary.netVariance)} (
                        {result.summary.netVariance > 0 ? "+" : ""}
                        {result.summary.netVariancePct.toFixed(1)}%)
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                      <div className="text-[11px] text-[#64625d]">Flagged Variances</div>
                      <div className="text-lg font-bold font-mono-tabular mt-0.5">
                        {result.summary.flaggedCount} / {result.summary.totalLines}
                      </div>
                    </div>
                  </div>

                  {/* Variance Table */}
                  <div className="overflow-x-auto rounded-xl border border-[#e5e2dc]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#faf9f7] border-b border-[#e5e2dc] text-[#52504b]">
                        <tr>
                          <th className="py-2.5 px-3 font-medium">Cost Centre</th>
                          <th className="py-2.5 px-3 font-medium">Category</th>
                          <th className="py-2.5 px-3 font-medium">Owner</th>
                          <th className="py-2.5 px-3 font-medium text-right">Budget</th>
                          <th className="py-2.5 px-3 font-medium text-right">Actual</th>
                          <th className="py-2.5 px-3 font-medium text-right">Variance</th>
                          <th className="py-2.5 px-3 font-medium">Rule Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#efede8]">
                        {result.lines.map((line) => (
                          <tr
                            key={line.id}
                            className={line.flagged ? "bg-amber-50/40" : "bg-white"}
                          >
                            <td className="py-2.5 px-3 font-mono-tabular text-[#52504b]">
                              {line.costCentre}
                            </td>
                            <td className="py-2.5 px-3 font-medium">{line.category}</td>
                            <td className="py-2.5 px-3 text-[#52504b]">{line.owner}</td>
                            <td className="py-2.5 px-3 text-right font-mono-tabular">
                              {formatINR(line.budget)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-tabular">
                              {formatINR(line.actual)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono-tabular font-semibold ${
                                line.varianceAmount > 0
                                  ? "text-rose-700"
                                  : line.varianceAmount < 0
                                    ? "text-emerald-700"
                                    : "text-[#64625d]"
                              }`}
                            >
                              {line.varianceAmount === 0
                                ? "₹0 (0.0%)"
                                : `${formatINR(Math.abs(line.varianceAmount))} ${
                                    line.direction
                                  } (${line.variancePct > 0 ? "+" : ""}${line.variancePct.toFixed(
                                    1
                                  )}%)`}
                            </td>
                            <td className="py-2.5 px-3">
                              {line.flagged ? (
                                <div className="flex flex-col items-start gap-0.5">
                                  <span
                                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                      line.direction === "over"
                                        ? "bg-rose-100 text-rose-800"
                                        : "bg-amber-100 text-amber-800"
                                    }`}
                                  >
                                    {line.direction === "over" ? "FLAGGED OVER" : "FLAGGED UNDER"}
                                  </span>
                                  {line.flagReason && (
                                    <span className="text-[10px] font-mono-tabular text-[#64625d]">
                                      {line.flagReason}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600">
                                  Within rule
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={() => goToStep(2)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#141413] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#2c2c2a] cursor-pointer"
                    >
                      Next: Request Explanations ({result.summary.flaggedCount} flagged)
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* STEP 2: Request Explanations & Simulated Owner Replies */}
        {currentStep === 2 && result && (
          <section className="flex-1 rounded-2xl border border-[#e5e2dc] bg-white p-6 shadow-xs flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-[#6d28d9] font-medium">
                  Step 2 of 4 · Owner Explanations
                </span>
                <h2 className="text-lg font-semibold mt-0.5">
                  Cost-Centre Owner Outreach &amp; Commentary
                </h2>
                <p className="text-xs text-[#64625d] mt-0.5">
                  Review outreach drafts and record cost-centre owner responses.
                </p>
              </div>

              <div className="flex items-center gap-2">
                {result.aiStatus && (
                  <span
                    title={result.aiStatus.note}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                      result.aiStatus.engine !== "rule_fallback"
                        ? "border-[#ddd2fe] bg-[#f3efff] text-[#5b21b6]"
                        : "border-[#e5e2dc] bg-[#faf9f7] text-[#52504b]"
                    }`}
                  >
                    <Sparkles className="h-3 w-3" />
                    {result.aiStatus.engine !== "rule_fallback"
                      ? `AI · ${result.aiStatus.model}`
                      : "Fallback Rules"}
                  </span>
                )}
                <button
                  type="button"
                  disabled={loading || flaggedLines.length === 0}
                  onClick={() => handleApplyReplies()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#6d28d9] text-white px-3.5 py-2 text-xs font-medium hover:bg-[#5b21b6] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  Submit All Replies
                </button>
              </div>
            </div>

            {flaggedLines.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#d6d2c9] p-8 text-center text-xs text-[#64625d]">
                No lines exceeded your variance threshold. Go back to Step 1 to adjust the rule or upload another CSV.
              </div>
            ) : (
              <div className="space-y-4">
                {flaggedLines.map((line) => (
                  <div
                    key={line.id}
                    className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular text-xs font-semibold bg-white border border-[#e5e2dc] rounded px-2 py-0.5">
                          {line.costCentre}
                        </span>
                        <span className="text-sm font-semibold">{line.category}</span>
                        <span className="text-xs text-[#64625d]">
                          · Owner: {line.owner} ({line.ownerEmail})
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular text-xs font-semibold text-rose-700">
                          {formatINR(line.actual)} vs {formatINR(line.budget)} (
                          {formatINR(Math.abs(line.varianceAmount))} {line.direction})
                        </span>
                        {line.replyStatus === "explained" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[11px] font-medium">
                            <CheckCircle2 className="h-3 w-3" />
                            {line.replyClassification}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-900 px-2.5 py-0.5 text-[11px] font-medium">
                            <Clock className="h-3 w-3" />
                            Pending explanation
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                      <div className="lg:col-span-5 rounded-lg border border-[#e5e2dc] bg-white p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#52504b]">
                            <Mail className="h-3.5 w-3.5" />
                            Draft Outreach Message
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyOutreach(line)}
                            className="inline-flex items-center gap-1 text-[11px] text-[#5b21b6] hover:underline cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            {copiedId === line.id ? "Copied" : "Copy"}
                          </button>
                        </div>
                        <div className="text-[11px] font-medium text-[#141413]">
                          Subject: {line.outreachSubject}
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-xs text-[#52504b] leading-relaxed">
                          {line.outreachDraft}
                        </pre>
                      </div>

                      <div className="lg:col-span-7 rounded-lg border border-[#e5e2dc] bg-white p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-[#52504b]">
                            Owner Response
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyDrafts((prev) => ({
                                ...prev,
                                [line.id]: "",
                              }));
                              void handleApplyReplies({
                                ...replyDrafts,
                                [line.id]: "",
                              });
                            }}
                            className="text-[11px] text-[#64625d] hover:underline cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>

                        <textarea
                          rows={3}
                          value={replyDrafts[line.id] ?? ""}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({
                              ...prev,
                              [line.id]: e.target.value,
                            }))
                          }
                          placeholder="Enter owner response..."
                          className="w-full rounded-lg border border-[#d6d2c9] p-2 text-xs focus:outline-none focus:border-[#141413]"
                        />

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#64625d]">
                            {line.replyTriageNote}
                          </span>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              handleApplyReplies({
                                [line.id]: replyDrafts[line.id] ?? "",
                              })
                            }
                            className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[#141413] text-white px-2.5 py-1.5 text-xs font-medium hover:bg-[#2c2c2a] cursor-pointer"
                          >
                            Submit Reply
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </div>

                        <div className="rounded-lg border border-[#e5e2dc] bg-[#faf9f7] p-2.5">
                          <div className="text-[10px] uppercase tracking-wider text-[#64625d] font-medium">
                            Grounded Commentary Line
                          </div>
                          <p
                            className={`text-xs mt-1 ${
                              line.generatedCommentary === "Pending explanation"
                                ? "font-semibold text-amber-800"
                                : "text-[#141413]"
                            }`}
                          >
                            {line.generatedCommentary}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-auto flex items-center justify-between pt-3 border-t border-[#efede8]">
              <button
                type="button"
                onClick={() => goToStep(1)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d2c9] bg-white px-4 py-2 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Upload &amp; Variances
              </button>
              <button
                type="button"
                onClick={() => goToStep(3)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#141413] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#2c2c2a] cursor-pointer"
              >
                Next: Controller Review &amp; Approve
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>
        )}

        {/* STEP 3: Controller Review & Approve */}
        {currentStep === 3 && result && (
          <section className="flex-1 rounded-2xl border border-[#e5e2dc] bg-white p-6 shadow-xs flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-emerald-700 font-medium">
                  Step 3 of 4 · Human Approval Gate (Controller Review)
                </span>
                <h2 className="text-lg font-semibold mt-0.5">
                  Edit, Approve, or Send Back Draft Commentary Report
                </h2>
              </div>

              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-[#64625d] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAllLinesInReview}
                    onChange={(e) => setShowAllLinesInReview(e.target.checked)}
                  />
                  Show non-flagged lines
                </label>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide ${
                    result.approval.status === "approved"
                      ? "bg-emerald-100 text-emerald-800"
                      : result.approval.status === "sent_back"
                        ? "bg-rose-100 text-rose-800"
                        : "bg-zinc-100 text-zinc-700"
                  }`}
                >
                  {result.approval.status.replace("_", " ")}
                </span>
              </div>
            </div>

            {result.executiveSummary && (
              <div className="rounded-xl border border-[#ddd2fe] bg-[#f8f6ff] p-4 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#5b21b6]">
                    <Sparkles className="h-3.5 w-3.5" />
                    Executive Close Summary
                  </div>
                  <p className="text-xs text-[#141413] leading-relaxed">
                    {result.executiveSummary}
                  </p>
                </div>
                {result.aiStatus && (
                  <span className="shrink-0 rounded-full border border-[#ddd2fe] bg-white px-2.5 py-0.5 text-[10px] font-mono-tabular text-[#5b21b6]">
                    {result.aiStatus.engine !== "rule_fallback"
                      ? result.aiStatus.model
                      : "Deterministic"}
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 flex-1 items-start">
              <div className="xl:col-span-8 space-y-3">
                {reviewLines.map((line) => {
                  const lineStatus = line.lineReviewStatus ?? "pending";
                  const isLineEdited =
                    (commentaryEdits[line.id] ?? line.controllerCommentary) !==
                    line.generatedCommentary;

                  return (
                    <div
                      key={line.id}
                      className={`rounded-xl border p-4 space-y-2.5 ${
                        lineStatus === "approved"
                          ? "border-emerald-200 bg-emerald-50/30"
                          : lineStatus === "sent_back"
                            ? "border-rose-200 bg-rose-50/30"
                            : "border-[#e5e2dc] bg-[#faf9f7]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold bg-white border border-[#e5e2dc] rounded px-2 py-0.5">
                            {line.costCentre}
                          </span>
                          <span className="font-semibold text-sm">{line.category}</span>
                          <span className="font-mono-tabular text-[#64625d]">
                            ({formatINR(line.actual)} vs {formatINR(line.budget)})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {isLineEdited && (
                            <span className="rounded bg-blue-100 text-blue-800 px-1.5 py-0.5 text-[10px] font-medium">
                              Edited
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              lineStatus === "approved"
                                ? "bg-emerald-100 text-emerald-800"
                                : lineStatus === "sent_back"
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-zinc-200 text-zinc-700"
                            }`}
                          >
                            {lineStatus === "approved" && (
                              <CheckCircle2 className="h-3 w-3" />
                            )}
                            {lineStatus === "approved"
                              ? `Approved${line.lineApprovedBy ? ` · ${line.lineApprovedBy}` : ""}`
                              : lineStatus === "sent_back"
                                ? "Sent Back"
                                : "Pending Review"}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setCommentaryEdits((prev) => ({
                                ...prev,
                                [line.id]: line.generatedCommentary,
                              }))
                            }
                            className="inline-flex items-center gap-1 text-[11px] text-[#64625d] hover:text-[#141413] cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Reset
                          </button>
                        </div>
                      </div>

                      <textarea
                        rows={2}
                        value={commentaryEdits[line.id] ?? line.controllerCommentary}
                        onChange={(e) =>
                          setCommentaryEdits((prev) => ({
                            ...prev,
                            [line.id]: e.target.value,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6d2c9] bg-white p-2.5 text-xs focus:outline-none focus:border-[#141413]"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <input
                          type="text"
                          value={lineReviewNotes[line.id] ?? ""}
                          onChange={(e) =>
                            setLineReviewNotes((prev) => ({
                              ...prev,
                              [line.id]: e.target.value,
                            }))
                          }
                          placeholder="Review note..."
                          className="flex-1 min-w-[220px] rounded-lg border border-[#d6d2c9] bg-white px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => handleControllerAction("edit", line)}
                            className="rounded-lg border border-[#d6d2c9] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
                          >
                            Save Edit
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => handleControllerAction("send_back", line)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100 cursor-pointer"
                          >
                            <Send className="h-3 w-3" />
                            Send Back
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => handleControllerAction("approve", line)}
                            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                              lineStatus === "approved"
                                ? "bg-emerald-100 text-emerald-900 border border-emerald-300"
                                : "bg-emerald-700 text-white hover:bg-emerald-800"
                            }`}
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {lineStatus === "approved" ? "Approved" : "Approve"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="xl:col-span-4 rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-4 space-y-4">
                <div className="rounded-lg border border-[#e5e2dc] bg-white p-3 space-y-1">
                  <div className="text-[11px] font-medium text-[#52504b]">
                    Item Approval Progress
                  </div>
                  <div className="text-sm font-bold font-mono-tabular">
                    {reviewLines.filter((l) => l.lineReviewStatus === "approved").length} /{" "}
                    {reviewLines.length} items approved
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[#52504b] mb-1">
                    Controller Name <span className="text-rose-600">*</span>
                  </label>
                  <input
                    ref={controllerNameRef}
                    type="text"
                    value={controllerName}
                    onChange={(e) => {
                      setControllerName(e.target.value);
                      if (e.target.value.trim()) {
                        setControllerNameError(false);
                      }
                    }}
                    placeholder="Controller name"
                    className={`w-full rounded-lg border bg-white px-3 py-2 text-xs focus:outline-none ${
                      controllerNameError
                        ? "border-rose-500 ring-1 ring-rose-500"
                        : "border-[#d6d2c9] focus:border-[#141413]"
                    }`}
                  />
                  {controllerNameError && (
                    <p className="mt-1 text-[11px] text-rose-700">
                      Required before approving or sending back.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#52504b] mb-1">
                    Review Note
                  </label>
                  <textarea
                    rows={3}
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    placeholder="Review notes..."
                    className="w-full rounded-lg border border-[#d6d2c9] bg-white px-3 py-2 text-xs"
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => handleControllerAction("approve")}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 text-white px-4 py-2.5 text-xs font-semibold hover:bg-emerald-800 cursor-pointer"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Approve All &amp; Finalize Report
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleControllerAction("edit")}
                      className="rounded-lg border border-[#d6d2c9] bg-white px-3 py-2 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
                    >
                      Save All Edits
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleControllerAction("send_back")}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 hover:bg-rose-100 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send Back All
                    </button>
                  </div>
                  {isApproved ? (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#141413] text-white px-3 py-2 text-xs font-semibold hover:bg-[#2c2c2a] cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Export CSV
                      </button>
                      <button
                        type="button"
                        onClick={handleExportPdf}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#5b21b6] text-white px-3 py-2 text-xs font-semibold hover:bg-[#4c1d95] cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Export PDF
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#e5e2dc] bg-white px-4 py-2 text-xs font-medium text-[#8d8a83] cursor-not-allowed"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Export Locked Until Approved
                    </button>
                  )}
                </div>

                <div className="rounded-lg border border-[#e5e2dc] bg-white p-3 text-xs space-y-1">
                  <div>
                    <span className="text-[#64625d]">Approval Record: </span>
                    {result.approval.approvedBy ? (
                      <span className="font-semibold text-emerald-800">
                        Approved by {result.approval.approvedBy} on{" "}
                        {formatTimestamp(result.approval.approvedAt)}
                      </span>
                    ) : (
                      <span className="font-medium text-[#52504b]">
                        Not yet approved ({result.approval.status.replace("_", " ")})
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#64625d]">
                    Corrections recorded: {result.approval.correctionsCount} · Review time:{" "}
                    {formatSeconds(reviewElapsedSec)}
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-auto flex items-center justify-between pt-3 border-t border-[#efede8]">
              <button
                type="button"
                onClick={() => goToStep(2)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d2c9] bg-white px-4 py-2 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Owner Replies
              </button>
              <button
                type="button"
                onClick={() => goToStep(4)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#141413] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#2c2c2a] cursor-pointer"
              >
                Next: Export &amp; Impact Benchmark
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>
        )}

        {/* STEP 4: Export CSV & Measured Difference */}
        {currentStep === 4 && result && (
          <section className="flex-1 rounded-2xl border border-[#e5e2dc] bg-white p-6 shadow-xs flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-[#64625d]">
                  Step 4 of 4 · Approved Export &amp; Measured Difference
                </span>
                <h2 className="text-lg font-semibold mt-0.5">
                  Download Approved Close Report &amp; Compare Runs
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isApproved ? (
                  <>
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 text-white px-4 py-2 text-xs font-semibold hover:bg-emerald-800 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export Approved CSV
                    </button>
                    <button
                      type="button"
                      onClick={handleExportPdf}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#5b21b6] text-white px-4 py-2 text-xs font-semibold hover:bg-[#4c1d95] cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Export Approved PDF Report
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-3.5 py-2 text-xs font-medium cursor-pointer"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Approve in Step 3 to Unlock Export
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRecordLiveBenchmark}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#141413] bg-white px-3.5 py-2 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
                >
                  <Timer className="h-3.5 w-3.5" />
                  Save Live Run to Benchmark
                </button>
              </div>
            </div>

            {result.executiveSummary && (
              <div className="rounded-xl border border-[#ddd2fe] bg-[#f8f6ff] p-4 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#5b21b6]">
                    <Sparkles className="h-3.5 w-3.5" />
                    Executive Close Summary
                  </div>
                  <p className="text-xs text-[#141413] leading-relaxed">
                    {result.executiveSummary}
                  </p>
                </div>
                {result.aiStatus && (
                  <span className="shrink-0 rounded-full border border-[#ddd2fe] bg-white px-2.5 py-0.5 text-[10px] font-mono-tabular text-[#5b21b6]">
                    {result.aiStatus.engine !== "rule_fallback"
                      ? result.aiStatus.model
                      : "Deterministic"}
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 flex-1 items-start">
              {/* Audit & Manual Stopwatch Column */}
              <div className="xl:col-span-4 space-y-4">
                <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-4 space-y-2 text-xs">
                  <div className="font-semibold">{result.caseTitle}</div>
                  <div className="font-mono-tabular text-[#64625d]">
                    Total Active: {formatSeconds(runElapsedSec)} (incl.{" "}
                    {formatSeconds(reviewElapsedSec)} review) · Corrections:{" "}
                    {result.approval.correctionsCount}
                  </div>
                  {result.approval.approvedBy ? (
                    <div className="text-emerald-800 font-medium">
                      Approved by {result.approval.approvedBy} on{" "}
                      {formatTimestamp(result.approval.approvedAt)}
                    </div>
                  ) : (
                    <div className="text-amber-800 font-medium">
                      Status: {result.approval.status.replace("_", " ")} — approval pending in Step 3.
                    </div>
                  )}
                  {result.approval.history.length > 0 && (
                    <div className="pt-2 border-t border-[#e5e2dc] space-y-1 text-[11px] text-[#52504b]">
                      {result.approval.history.map((h, i) => (
                        <div key={`${h.timestamp}-${i}`}>
                          • <span className="font-medium uppercase">{h.action.replace("_", " ")}</span>{" "}
                          by {h.actor} at {formatTimestamp(h.timestamp)}
                          {h.note ? ` — "${h.note}"` : ""}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-4 space-y-3 text-xs">
                  <div className="font-medium text-[#52504b]">
                    Manual Baseline Timer:
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular text-sm font-semibold">
                      {formatSeconds(manualElapsedSec)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setManualTimerRunning((v) => !v)}
                      className="inline-flex items-center gap-1 rounded border border-[#d6d2c9] bg-white px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      {manualTimerRunning ? "Stop" : "Start"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setManualTimerRunning(false);
                        setManualElapsedSec(0);
                      }}
                      className="text-[11px] text-[#64625d] underline cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[#64625d]">Manual corrections:</span>
                    <input
                      type="number"
                      min={0}
                      value={manualCorrectionsInput}
                      onChange={(e) => setManualCorrectionsInput(Number(e.target.value) || 0)}
                      className="w-16 rounded border border-[#d6d2c9] bg-white px-2 py-1 font-mono-tabular text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Benchmark Comparison Column */}
              <div className="xl:col-span-8 space-y-4">
                {benchmarks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#d6d2c9] p-10 text-center text-xs text-[#64625d]">
                    No benchmark runs recorded yet. Click{" "}
                    <span className="font-semibold text-[#141413]">
                      Save Live Run to Benchmark
                    </span>{" "}
                    above to record this run.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {benchmarkTotals && (
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                        <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                          <div className="text-[11px] text-[#64625d]">Total Manual Time</div>
                          <div className="text-base font-bold font-mono-tabular mt-0.5">
                            {formatSeconds(benchmarkTotals.totalManualSec)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                          <div className="text-[11px] text-[#64625d]">
                            Total Assisted Time (incl. Review)
                          </div>
                          <div className="text-base font-bold font-mono-tabular mt-0.5 text-emerald-700">
                            {formatSeconds(benchmarkTotals.totalAssistedSec)}
                            <span className="ml-1.5 text-xs font-normal text-[#64625d]">
                              ({formatSeconds(benchmarkTotals.totalReviewSec)} review)
                            </span>
                          </div>
                        </div>
                        <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                          <div className="text-[11px] text-[#64625d]">Active Time Reduction</div>
                          <div className="text-base font-bold font-mono-tabular mt-0.5 text-[#6d28d9]">
                            {benchmarkTotals.pctSaved}% faster
                          </div>
                        </div>
                        <div className="rounded-xl border border-[#e5e2dc] bg-[#faf9f7] p-3">
                          <div className="text-[11px] text-[#64625d]">
                            Corrections (Manual vs Assisted)
                          </div>
                          <div className="text-base font-bold font-mono-tabular mt-0.5">
                            {benchmarkTotals.manualCorrections} →{" "}
                            {benchmarkTotals.assistedCorrections}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="overflow-x-auto rounded-xl border border-[#e5e2dc]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#faf9f7] border-b border-[#e5e2dc] text-[#52504b]">
                          <tr>
                            <th className="py-2.5 px-3 font-medium">Uploaded Case</th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              Manual Active Time
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              Manual Corrections
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              Assisted Total (incl. Review)
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              Review Portion
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              Assisted Corrections
                            </th>
                            <th className="py-2.5 px-3 font-medium">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#efede8]">
                          {benchmarks.map((b) => (
                            <tr key={b.caseId}>
                              <td className="py-2.5 px-3 font-medium">{b.caseTitle}</td>
                              <td className="py-2.5 px-3 text-right font-mono-tabular">
                                {formatSeconds(b.manualActiveSeconds)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-tabular">
                                {b.manualCorrections}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-tabular font-semibold text-emerald-700">
                                {formatSeconds(b.assistedActiveSeconds)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-tabular text-[#64625d]">
                                {formatSeconds(b.assistedReviewSeconds)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-tabular">
                                {b.assistedCorrections}
                              </td>
                              <td className="py-2.5 px-3 text-[#64625d]">
                                {b.assistedNotes}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-auto flex items-center justify-between pt-3 border-t border-[#efede8]">
              <button
                type="button"
                onClick={() => goToStep(3)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d2c9] bg-white px-4 py-2 text-xs font-medium hover:bg-[#faf9f7] cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Review &amp; Approve
              </button>
              <button
                type="button"
                onClick={handleResetForNewUpload}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#141413] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#2c2c2a] cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Start New CSV Upload
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
