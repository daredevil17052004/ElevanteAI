export type JobStatus = "pending" | "processing" | "completed" | "failed";

export type ApprovalStatus = "draft" | "approved" | "sent_back";

export type ReplyStatus = "pending_explanation" | "explained";

export interface VarianceRule {
  minAbsoluteVariance: number;
  minPercentVariance: number;
  operator: "or" | "and";
}

export interface BudgetActualRow {
  id: string;
  costCentre: string;
  category: string;
  owner: string;
  ownerEmail: string;
  budget: number;
  actual: number;
}

export type LineReviewStatus = "pending" | "approved" | "sent_back";

export interface EvaluatedVarianceLine extends BudgetActualRow {
  varianceAmount: number;
  variancePct: number;
  direction: "over" | "under" | "on_budget";
  flagged: boolean;
  flagReason: string | null;
  outreachSubject: string;
  outreachDraft: string;
  simulatedReply: string;
  replyReceivedAt: string | null;
  replyStatus: ReplyStatus;
  replyTriageNote: string;
  replyClassification: string | null;
  generatedCommentary: string;
  controllerCommentary: string;
  wasEditedByController: boolean;
  aiEngine: "google_gemini" | "ai_gateway" | "rule_fallback";
  aiModel: string | null;
  lineReviewStatus: LineReviewStatus;
  lineApprovedBy: string | null;
  lineApprovedAt: string | null;
  lineReviewNote: string;
}

export interface CloseSummary {
  totalBudget: number;
  totalActual: number;
  netVariance: number;
  netVariancePct: number;
  totalLines: number;
  flaggedCount: number;
  explainedCount: number;
  pendingExplanationCount: number;
}

export interface ControllerApproval {
  status: ApprovalStatus;
  controllerName: string;
  reviewedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  reviewNotes: string;
  correctionsCount: number;
  history: Array<{
    action: "edit" | "approve" | "send_back";
    actor: string;
    timestamp: string;
    note?: string;
  }>;
}

export interface CloseReportResult {
  caseId: string | null;
  caseTitle: string;
  periodLabel: string;
  rule: VarianceRule;
  summary: CloseSummary;
  executiveSummary: string;
  aiStatus: {
    engine: "google_gemini" | "ai_gateway" | "rule_fallback";
    model: string | null;
    note: string;
  };
  lines: EvaluatedVarianceLine[];
  approval: ControllerApproval;
}

export interface MarketplaceJobRecord {
  id: string;
  userId: string;
  agentId: string;
  agentName: string;
  marketplaceForwarded: boolean;
  status: JobStatus;
  inputPayload: {
    caseId: string | null;
    caseTitle: string;
    periodLabel: string;
    csvText: string;
    rule: VarianceRule;
  };
  outputResult: CloseReportResult | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  durationMs: number | null;
}

export interface BenchmarkRunRecord {
  caseId: string;
  caseTitle: string;
  manualActiveSeconds: number;
  manualCorrections: number;
  manualNotes: string;
  assistedActiveSeconds: number;
  assistedReviewSeconds: number;
  assistedCorrections: number;
  assistedNotes: string;
  source: "measured_demo" | "live_user_run";
  recordedAt: string;
}
