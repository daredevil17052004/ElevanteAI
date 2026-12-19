import { EvaluatedVarianceLine, ReplyStatus } from "../types/close.js";
import { formatINR, formatVariancePhrase } from "./varianceEngine.js";

export interface VeraReplyAnalysis {
  replyStatus: ReplyStatus;
  triageNote: string;
  classification: string | null;
  cleanedReply: string;
}

const NON_SUBSTANTIVE_PATTERNS = [
  /\booo\b/i,
  /\bout of office\b/i,
  /\bon leave\b/i,
  /\bwill check\b/i,
  /\blet me check\b/i,
  /\bget back to you\b/i,
  /\bping you\b/i,
  /\bnot sure\b/i,
  /\bdon'?t know\b/i,
  /\btbd\b/i,
  /\blook into it\b/i,
];

const SUBSTANTIVE_EVIDENCE_PATTERNS = [
  /\brenewal\b/i,
  /\blicen[cs]e\b/i,
  /\bannual\b/i,
  /\bpaid\b/i,
  /\binvoice\b/i,
  /\baccru/i,
  /\bdeferr/i,
  /\bpostponed\b/i,
  /\bcampaign\b/i,
  /\bhire|hires|hiring|placement\b/i,
  /\bcluster|provisioned|server|cloud\b/i,
  /\bsow\b/i,
  /\bapproved\b/i,
  /\bcontract\b/i,
  /\bovertime|upgrade|seat|seats\b/i,
  /\bcutoff|timing|shifted|moved\b/i,
];

export function draftOwnerOutreach(
  line: Pick<
    EvaluatedVarianceLine,
    | "costCentre"
    | "category"
    | "owner"
    | "budget"
    | "actual"
    | "varianceAmount"
    | "variancePct"
    | "flagged"
  >,
  periodLabel: string
): { subject: string; body: string } {
  const variancePhrase = formatVariancePhrase(
    line.varianceAmount,
    line.variancePct
  );
  const subject = `[Month-End Close · ${periodLabel}] Variance explanation needed: ${line.category} (${line.costCentre})`;

  const body = [
    `Hi ${line.owner.split(" ")[0]},`,
    ``,
    `During the ${periodLabel} close check, ${line.category} (${line.costCentre}) came in at ${formatINR(line.actual)} against a budget of ${formatINR(line.budget)} — ${variancePhrase}.`,
    ``,
    `Could you reply with a brief explanation of what drove this variance and whether it is one-off, a timing shift, or recurring?`,
    ``,
    `Thanks,`,
    `Finance Close Assistant`,
  ].join("\n");

  return { subject, body };
}

/**
 * Vera-inspired reply triage:
 * 1. Empty / missing reply -> Pending explanation.
 * 2. Out-of-office, deferral, or vague non-answer without cost driver evidence -> Pending explanation.
 * 3. Substantive reply -> Classify driver/recurrence and ground commentary strictly in numbers + reply.
 */
export function evaluateOwnerReply(rawReply: string): VeraReplyAnalysis {
  const cleanedReply = rawReply.replace(/\s+/g, " ").trim();

  if (!cleanedReply) {
    return {
      replyStatus: "pending_explanation",
      triageNote: "No reply received from cost-centre owner yet.",
      classification: null,
      cleanedReply: "",
    };
  }

  const hitsDeflection = NON_SUBSTANTIVE_PATTERNS.some((rx) =>
    rx.test(cleanedReply)
  );
  const hasSubstantiveEvidence = SUBSTANTIVE_EVIDENCE_PATTERNS.some((rx) =>
    rx.test(cleanedReply)
  );

  if ((hitsDeflection && !hasSubstantiveEvidence) || cleanedReply.length < 10) {
    return {
      replyStatus: "pending_explanation",
      triageNote:
        "Reply detected as OOO / deferral / insufficient detail — held as Pending explanation.",
      classification: "Needs Follow-up",
      cleanedReply,
    };
  }

  const classification = classifyReplyDriver(cleanedReply);
  return {
    replyStatus: "explained",
    triageNote: `Verified owner explanation (${classification}).`,
    classification,
    cleanedReply,
  };
}

function classifyReplyDriver(reply: string): string {
  if (/annual|renewal|licen[cs]e|subscription/i.test(reply)) {
    return "Timing / Annual Renewal";
  }
  if (/accru|cutoff|deferr|postponed|moved to|next month/i.test(reply)) {
    return "Timing / Deferral";
  }
  if (/campaign|webinar|abm|ads|spend/i.test(reply)) {
    return "Approved Campaign Volume";
  }
  if (/hire|hires|placement|search firm|recruiting/i.test(reply)) {
    return "One-Off Hiring Fee";
  }
  if (/cluster|provisioned|load-test|scaled|usage/i.test(reply)) {
    return "One-Off Usage Spike";
  }
  return "Owner Explained";
}

export function generateGroundedCommentary(
  line: Pick<
    EvaluatedVarianceLine,
    | "category"
    | "costCentre"
    | "owner"
    | "budget"
    | "actual"
    | "varianceAmount"
    | "variancePct"
    | "flagged"
  >,
  analysis: VeraReplyAnalysis
): string {
  const variancePhrase = formatVariancePhrase(
    line.varianceAmount,
    line.variancePct
  );

  if (!line.flagged) {
    return `${line.category} closed within threshold at ${formatINR(line.actual)} vs. ${formatINR(line.budget)} budget (${variancePhrase}).`;
  }

  if (analysis.replyStatus === "pending_explanation") {
    return "Pending explanation";
  }

  const normalizedQuote = analysis.cleanedReply.replace(/\.+$/, "");
  const classificationSuffix = analysis.classification
    ? ` [${analysis.classification}]`
    : "";

  return `${line.category} was ${formatINR(line.actual)} against an ${formatINR(line.budget)} budget (${variancePhrase}). ${line.owner} noted: "${normalizedQuote}."${classificationSuffix}`;
}
