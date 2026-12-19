import PDFDocument from "pdfkit";
import { ConflictError } from "../lib/errors.js";
import { MarketplaceJobRecord } from "../types/close.js";

function sanitizeForPdf(text: string): string {
  return text
    .replace(/₹\s*/g, "INR ")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/→/g, "->")
    .replace(/[—–]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
}

function formatPdfInr(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 0,
  }).format(abs);
  return amount < 0 ? `-INR ${formatted}` : `INR ${formatted}`;
}

function formatPdfTimestamp(iso: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "medium",
  });
}

function ensureSpace(doc: PDFKit.PDFDocument, neededHeight: number): void {
  const bottomLimit = doc.page.height - doc.page.margins.bottom;
  if (doc.y + neededHeight > bottomLimit) {
    doc.addPage();
  }
}

export async function buildApprovedClosePdf(job: MarketplaceJobRecord): Promise<{
  filename: string;
  pdfBuffer: Buffer;
}> {
  const result = job.outputResult;
  if (!result) {
    throw new ConflictError("Job has not produced a close report yet.");
  }
  if (result.approval.status !== "approved") {
    throw new ConflictError(
      "PDF export is locked until the controller approves the draft."
    );
  }

  const slug = (result.caseId || result.caseTitle)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const filename = `month-end-close-${slug}-${job.id.slice(0, 8)}.pdf`;

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 44,
      info: {
        Title: `${sanitizeForPdf(result.caseTitle)} - Month-End Close Report`,
        Author: sanitizeForPdf(result.approval.approvedBy ?? "Controller"),
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;

    // Header
    doc
      .font("Helvetica-Bold")
      .fontSize(17)
      .fillColor("#141413")
      .text("MONTH-END CLOSE VARIANCE & COMMENTARY REPORT", leftX, doc.y);
    doc.moveDown(0.3);
    doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor("#52504b")
      .text(
        sanitizeForPdf(
          `${result.caseTitle}  |  Period: ${result.periodLabel}  |  Job ID: ${job.id.slice(0, 8)}`
        )
      );
    doc.moveDown(0.7);

    // Approval Stamp Box
    const stampTop = doc.y;
    doc
      .roundedRect(leftX, stampTop, pageWidth, 58, 6)
      .fillAndStroke("#ecfdf5", "#a7f3d0");
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#065f46")
      .text(
        sanitizeForPdf(
          `APPROVED BY: ${result.approval.approvedBy ?? "-"}   |   APPROVED AT: ${formatPdfTimestamp(
            result.approval.approvedAt
          )}`
        ),
        leftX + 12,
        stampTop + 10,
        { width: pageWidth - 24 }
      );
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#064e3b")
      .text(
        sanitizeForPdf(
          `Controller Corrections: ${result.approval.correctionsCount}   |   Review Note: ${
            result.approval.reviewNotes || "Approved for close pack."
          }`
        ),
        leftX + 12,
        stampTop + 28,
        { width: pageWidth - 24 }
      );
    doc.y = stampTop + 70;

    // Executive Summary
    if (result.executiveSummary) {
      ensureSpace(doc, 70);
      doc
        .font("Helvetica-Bold")
        .fontSize(11)
        .fillColor("#5b21b6")
        .text("EXECUTIVE CLOSE SUMMARY", leftX, doc.y);
      doc.moveDown(0.25);
      doc
        .font("Helvetica")
        .fontSize(9.5)
        .fillColor("#141413")
        .text(sanitizeForPdf(result.executiveSummary), {
          width: pageWidth,
          lineGap: 2,
        });
      doc.moveDown(0.8);
    }

    // Financial Totals & Applied Rule
    ensureSpace(doc, 65);
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor("#141413")
      .text("SUMMARY & APPLIED VARIANCE RULE", leftX, doc.y);
    doc.moveDown(0.25);
    doc
      .font("Helvetica")
      .fontSize(9.5)
      .fillColor("#3f3e3b")
      .text(
        sanitizeForPdf(
          `Total Budget: ${formatPdfInr(result.summary.totalBudget)}   |   Total Actuals: ${formatPdfInr(
            result.summary.totalActual
          )}   |   Net Variance: ${formatPdfInr(result.summary.netVariance)} (${
            result.summary.netVariance > 0 ? "+" : ""
          }${result.summary.netVariancePct.toFixed(1)}%)`
        )
      );
    doc.text(
      sanitizeForPdf(
        `Flagged Lines: ${result.summary.flaggedCount} of ${result.summary.totalLines}   |   Explained: ${
          result.summary.explainedCount
        }   |   Pending Explanation: ${
          result.summary.pendingExplanationCount
        }   |   Rule: |Var| >= ${formatPdfInr(
          result.rule.minAbsoluteVariance
        )} ${(result.rule.operator ?? "or").toUpperCase()} |%| >= ${
          result.rule.minPercentVariance
        }%`
      )
    );
    doc.moveDown(0.9);

    // Line-by-Line Variance Table
    ensureSpace(doc, 60);
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor("#141413")
      .text("BUDGET VS. ACTUALS SUMMARY", leftX, doc.y);
    doc.moveDown(0.35);

    const colWidths = [56, 134, 82, 72, 72, 91];
    const headers = ["CC", "Category", "Owner", "Budget", "Actual", "Variance"];

    const drawTableRow = (cells: string[], isHeader = false, highlight = false) => {
      ensureSpace(doc, 22);
      const y = doc.y;
      if (isHeader) {
        doc.rect(leftX, y, pageWidth, 18).fill("#f3f1ec");
      } else if (highlight) {
        doc.rect(leftX, y, pageWidth, 18).fill("#fffbeb");
      }
      let x = leftX + 4;
      doc
        .font(isHeader ? "Helvetica-Bold" : "Helvetica")
        .fontSize(8.2)
        .fillColor("#141413");
      for (let i = 0; i < cells.length; i += 1) {
        doc.text(sanitizeForPdf(cells[i]), x, y + 5, {
          width: colWidths[i] - 6,
          lineBreak: false,
          ellipsis: true,
        });
        x += colWidths[i];
      }
      doc.y = y + 18;
      doc
        .moveTo(leftX, doc.y)
        .lineTo(leftX + pageWidth, doc.y)
        .lineWidth(0.4)
        .strokeColor("#e5e2dc")
        .stroke();
    };

    drawTableRow(headers, true, false);
    for (const line of result.lines) {
      const varLabel =
        line.varianceAmount === 0
          ? "INR 0 (0.0%)"
          : `${formatPdfInr(Math.abs(line.varianceAmount))} ${line.direction} (${
              line.variancePct > 0 ? "+" : ""
            }${line.variancePct.toFixed(1)}%)`;
      drawTableRow(
        [
          line.costCentre,
          line.category,
          line.owner,
          formatPdfInr(line.budget),
          formatPdfInr(line.actual),
          varLabel,
        ],
        false,
        line.flagged
      );
    }

    doc.moveDown(1);

    // Detailed Explanations & Controller Commentary
    ensureSpace(doc, 50);
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor("#141413")
      .text("VARIANCE EXPLANATIONS & CONTROLLER COMMENTARY", leftX, doc.y);
    doc.moveDown(0.4);

    for (const line of result.lines) {
      ensureSpace(doc, 92);
      const cardY = doc.y;
      const statusBadge = !line.flagged
        ? "WITHIN RULE"
        : line.replyStatus === "explained"
          ? `EXPLAINED${line.replyClassification ? ` (${line.replyClassification})` : ""}`
          : "PENDING EXPLANATION";

      doc
        .font("Helvetica-Bold")
        .fontSize(9.5)
        .fillColor("#141413")
        .text(
          sanitizeForPdf(
            `${line.costCentre} - ${line.category}   |   Owner: ${line.owner} (${line.ownerEmail})   |   ${statusBadge}`
          ),
          leftX,
          cardY,
          { width: pageWidth }
        );

      const varSummary =
        line.varianceAmount === 0
          ? "INR 0 (0.0% on budget)"
          : `${formatPdfInr(Math.abs(line.varianceAmount))} ${line.direction} (${
              line.variancePct > 0 ? "+" : ""
            }${line.variancePct.toFixed(1)}%)`;

      doc
        .font("Helvetica")
        .fontSize(8.5)
        .fillColor("#52504b")
        .text(
          sanitizeForPdf(
            `Numbers: Actual ${formatPdfInr(line.actual)} vs. Budget ${formatPdfInr(
              line.budget
            )} -> ${varSummary}${
              line.flagReason ? `   |   Rule Trigger: ${line.flagReason}` : ""
            }`
          ),
          { width: pageWidth }
        );

      if (line.flagged) {
        doc
          .font("Helvetica")
          .fontSize(8.5)
          .fillColor("#3f3e3b")
          .text(
            sanitizeForPdf(
              `Owner Response: ${
                line.simulatedReply
                  ? `"${line.simulatedReply}"`
                  : "No owner response received."
              }`
            ),
            { width: pageWidth }
          );
      }

      doc
        .font("Helvetica-Bold")
        .fontSize(8.8)
        .fillColor("#141413")
        .text(
          sanitizeForPdf(
            `Controller Commentary${
              line.wasEditedByController ? " (Edited)" : ""
            }: ${line.controllerCommentary}`
          ),
          { width: pageWidth }
        );

      const approvalLine = `Review: ${(line.lineReviewStatus ?? "approved").toUpperCase()}${
        line.lineApprovedBy
          ? ` by ${line.lineApprovedBy} at ${formatPdfTimestamp(line.lineApprovedAt)}`
          : ""
      }${line.lineReviewNote ? ` | Note: ${line.lineReviewNote}` : ""}`;

      doc
        .font("Helvetica")
        .fontSize(8)
        .fillColor("#64625d")
        .text(sanitizeForPdf(approvalLine), { width: pageWidth });

      doc.moveDown(0.35);
      doc
        .moveTo(leftX, doc.y)
        .lineTo(leftX + pageWidth, doc.y)
        .lineWidth(0.5)
        .strokeColor("#e5e2dc")
        .stroke();
      doc.moveDown(0.45);
    }

    // Audit History
    if (result.approval.history.length > 0) {
      ensureSpace(doc, 60);
      doc
        .font("Helvetica-Bold")
        .fontSize(11)
        .fillColor("#141413")
        .text("CONTROLLER AUDIT TRAIL", leftX, doc.y);
      doc.moveDown(0.3);
      for (const entry of result.approval.history) {
        ensureSpace(doc, 18);
        doc
          .font("Helvetica")
          .fontSize(8.5)
          .fillColor("#52504b")
          .text(
            sanitizeForPdf(
              `- ${entry.action.toUpperCase()} by ${entry.actor} at ${formatPdfTimestamp(
                entry.timestamp
              )}${entry.note ? ` - "${entry.note}"` : ""}`
            ),
            { width: pageWidth }
          );
      }
    }

    doc.end();
  });

  return { filename, pdfBuffer };
}
