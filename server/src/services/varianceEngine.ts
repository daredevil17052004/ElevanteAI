import {
  BudgetActualRow,
  CloseSummary,
  EvaluatedVarianceLine,
  VarianceRule,
} from "../types/close.js";
import { ValidationError } from "../lib/errors.js";

export const DEFAULT_VARIANCE_RULE: VarianceRule = {
  minAbsoluteVariance: 10000,
  minPercentVariance: 10,
  operator: "or",
};

export function formatINR(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 0,
  }).format(abs);
  return amount < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

export function formatVariancePhrase(
  varianceAmount: number,
  variancePct: number
): string {
  if (varianceAmount === 0) {
    return "₹0 (on budget)";
  }
  const absFormatted = formatINR(Math.abs(varianceAmount));
  const pctSign = variancePct > 0 ? "+" : "";
  const dirLabel = varianceAmount > 0 ? "over" : "under";
  return `${absFormatted} ${dirLabel} (${pctSign}${variancePct.toFixed(1)}%)`;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCurrencyNumber(raw: string, fieldLabel: string, rowNum: number): number {
  let cleaned = raw
    .replace(/₹/g, "")
    .replace(/INR/gi, "")
    .replace(/,/g, "")
    .replace(/\s+/g, "")
    .trim();

  if (/^\(.+\)$/.test(cleaned)) {
    cleaned = `-${cleaned.slice(1, -1)}`;
  }

  if (!cleaned) {
    throw new ValidationError(`Row ${rowNum}: missing ${fieldLabel} value`);
  }

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) {
    throw new ValidationError(
      `Row ${rowNum}: invalid numeric value "${raw}" for ${fieldLabel}`
    );
  }
  return Math.round(parsed);
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findColumnIndex(headers: string[], aliases: string[]): number {
  return headers.findIndex((h) => aliases.includes(h));
}

export function parseBudgetActualCsv(csvText: string): BudgetActualRow[] {
  const rawLines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (rawLines.length < 2) {
    throw new ValidationError(
      "CSV must include a header row and at least one budget/actual line item."
    );
  }

  const headerCells = splitCsvLine(rawLines[0]).map(normalizeHeader);

  const costCentreIdx = findColumnIndex(headerCells, [
    "costcentre",
    "costcenter",
    "costcentercode",
    "costcentrecode",
    "cc",
    "department",
    "dept",
  ]);
  const categoryIdx = findColumnIndex(headerCells, [
    "category",
    "lineitem",
    "item",
    "account",
    "spendcategory",
  ]);
  const ownerIdx = findColumnIndex(headerCells, [
    "owner",
    "ownername",
    "costcentreowner",
    "costcenterowner",
    "manager",
  ]);
  const ownerEmailIdx = findColumnIndex(headerCells, [
    "owneremail",
    "email",
    "contact",
  ]);
  const budgetIdx = findColumnIndex(headerCells, [
    "budget",
    "budgetinr",
    "budgetamount",
    "budgeted",
    "planned",
    "plan",
  ]);
  const actualIdx = findColumnIndex(headerCells, [
    "actual",
    "actuals",
    "actualinr",
    "actualamount",
    "actualspend",
    "spend",
    "spent",
    "spentamount",
  ]);

  if (categoryIdx === -1 || budgetIdx === -1 || actualIdx === -1) {
    throw new ValidationError(
      "CSV must contain Category, Budget, and Actual columns (Cost Centre and Owner are recommended)."
    );
  }

  const rows: BudgetActualRow[] = [];

  for (let i = 1; i < rawLines.length; i += 1) {
    const cells = splitCsvLine(rawLines[i]);
    const category = cells[categoryIdx]?.trim() || "";
    if (!category) {
      throw new ValidationError(`Row ${i + 1}: missing Category value`);
    }

    const costCentre =
      costCentreIdx !== -1 && cells[costCentreIdx]?.trim()
        ? cells[costCentreIdx].trim()
        : `CC-${String(i).padStart(3, "0")}`;
    const owner =
      ownerIdx !== -1 && cells[ownerIdx]?.trim()
        ? cells[ownerIdx].trim()
        : "Unassigned Owner";
    const ownerEmail =
      ownerEmailIdx !== -1 && cells[ownerEmailIdx]?.trim()
        ? cells[ownerEmailIdx].trim()
        : `${owner.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@company.local`;

    const budget = parseCurrencyNumber(cells[budgetIdx] ?? "", "Budget", i + 1);
    const actual = parseCurrencyNumber(cells[actualIdx] ?? "", "Actual", i + 1);

    rows.push({
      id: `${costCentre.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${i}`,
      costCentre,
      category,
      owner,
      ownerEmail,
      budget,
      actual,
    });
  }

  return rows;
}

export function evaluateVarianceRow(
  row: BudgetActualRow,
  rule: VarianceRule
): Omit<
  EvaluatedVarianceLine,
  | "outreachSubject"
  | "outreachDraft"
  | "simulatedReply"
  | "replyReceivedAt"
  | "replyStatus"
  | "replyTriageNote"
  | "replyClassification"
  | "generatedCommentary"
  | "controllerCommentary"
  | "wasEditedByController"
  | "aiEngine"
  | "aiModel"
  | "lineReviewStatus"
  | "lineApprovedBy"
  | "lineApprovedAt"
  | "lineReviewNote"
> {
  const varianceAmount = row.actual - row.budget;
  const variancePct =
    row.budget !== 0
      ? Math.round(((row.actual - row.budget) / row.budget) * 1000) / 10
      : row.actual === 0
        ? 0
        : 100;

  const direction: "over" | "under" | "on_budget" =
    varianceAmount > 0 ? "over" : varianceAmount < 0 ? "under" : "on_budget";

  const absVar = Math.abs(varianceAmount);
  const absPct = Math.abs(variancePct);

  const hitsAbsolute = absVar >= rule.minAbsoluteVariance && varianceAmount !== 0;
  const hitsPercent = absPct >= rule.minPercentVariance && varianceAmount !== 0;
  const flagged =
    rule.operator === "and"
      ? hitsAbsolute && hitsPercent
      : hitsAbsolute || hitsPercent;

  let flagReason: string | null = null;
  if (flagged) {
    const triggers: string[] = [];
    if (hitsAbsolute) {
      triggers.push(`|₹| ≥ ${formatINR(rule.minAbsoluteVariance)}`);
    }
    if (hitsPercent) {
      triggers.push(`|%| ≥ ${rule.minPercentVariance}%`);
    }
    flagReason = triggers.join(rule.operator === "and" ? " & " : " or ");
  }

  return {
    ...row,
    varianceAmount,
    variancePct,
    direction,
    flagged,
    flagReason,
  };
}

export function summarizeVarianceLines(
  lines: EvaluatedVarianceLine[]
): CloseSummary {
  const totalBudget = lines.reduce((sum, l) => sum + l.budget, 0);
  const totalActual = lines.reduce((sum, l) => sum + l.actual, 0);
  const netVariance = totalActual - totalBudget;
  const netVariancePct =
    totalBudget !== 0
      ? Math.round((netVariance / totalBudget) * 1000) / 10
      : 0;

  const flaggedLines = lines.filter((l) => l.flagged);
  const explainedCount = flaggedLines.filter(
    (l) => l.replyStatus === "explained"
  ).length;
  const pendingExplanationCount = flaggedLines.filter(
    (l) => l.replyStatus === "pending_explanation"
  ).length;

  return {
    totalBudget,
    totalActual,
    netVariance,
    netVariancePct,
    totalLines: lines.length,
    flaggedCount: flaggedLines.length,
    explainedCount,
    pendingExplanationCount,
  };
}
