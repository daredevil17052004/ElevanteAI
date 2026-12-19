import { ConflictError } from "../lib/errors.js";
import { MarketplaceJobRecord } from "../types/close.js";

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildApprovedCloseCsv(job: MarketplaceJobRecord): {
  filename: string;
  csvContent: string;
} {
  const result = job.outputResult;
  if (!result) {
    throw new ConflictError("Job has not produced a close report yet.");
  }

  if (result.approval.status !== "approved") {
    throw new ConflictError(
      "Report export is locked until the controller approves the draft."
    );
  }

  const headers = [
    "Job ID",
    "Case Title",
    "Period",
    "Cost Centre",
    "Category",
    "Owner",
    "Owner Email",
    "Budget (INR)",
    "Actual (INR)",
    "Variance (INR)",
    "Variance (%)",
    "Direction",
    "Flagged",
    "Reply Status",
    "Owner Reply",
    "Commentary",
    "Edited By Controller",
    "Line Review Status",
    "Line Approved By",
    "Line Approved At",
    "Line Review Note",
    "Approval Status",
    "Approved By",
    "Approved At",
    "Controller Notes",
  ];

  const rows = result.lines.map((line) => [
    job.id,
    result.caseTitle,
    result.periodLabel,
    line.costCentre,
    line.category,
    line.owner,
    line.ownerEmail,
    line.budget,
    line.actual,
    line.varianceAmount,
    `${line.variancePct.toFixed(1)}%`,
    line.direction,
    line.flagged ? "YES" : "NO",
    line.flagged
      ? line.replyStatus === "explained"
        ? "Explained"
        : "Pending explanation"
      : "Within threshold",
    line.simulatedReply,
    line.controllerCommentary,
    line.wasEditedByController ? "YES" : "NO",
    (line.lineReviewStatus ?? "approved").toUpperCase(),
    line.lineApprovedBy ?? result.approval.approvedBy ?? "",
    line.lineApprovedAt ?? result.approval.approvedAt ?? "",
    line.lineReviewNote ?? "",
    result.approval.status.toUpperCase(),
    result.approval.approvedBy ?? "",
    result.approval.approvedAt ?? "",
    result.approval.reviewNotes,
  ]);

  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];

  const slug = (result.caseId || result.caseTitle)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return {
    filename: `month-end-close-${slug}-${job.id.slice(0, 8)}.csv`,
    csvContent: `\uFEFF${lines.join("\r\n")}`,
  };
}
