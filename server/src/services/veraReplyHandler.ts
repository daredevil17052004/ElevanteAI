import { createGoogle } from "@ai-sdk/google";
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import { EvaluatedVarianceLine, ReplyStatus } from "../types/close.js";
import { formatINR, formatVariancePhrase } from "./varianceEngine.js";

export type AiEngine = "google_gemini" | "ai_gateway" | "rule_fallback";

export interface VeraReplyAnalysis {
  replyStatus: ReplyStatus;
  triageNote: string;
  classification: string | null;
  cleanedReply: string;
}

export interface AiReplyResult {
  analysis: VeraReplyAnalysis;
  commentary: string;
  engine: AiEngine;
  model: string | null;
  fallbackReason: string | null;
}

interface ResolvedModel {
  model: LanguageModel;
  modelLabel: string;
  engine: "google_gemini" | "ai_gateway";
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

function resolveConfiguredModel(): ResolvedModel | null {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return null;
  }

  const googleApiKey =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim();

  if (googleApiKey) {
    const googleModelId =
      process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    const googleProvider = createGoogle({ apiKey: googleApiKey });
    return {
      model: googleProvider(googleModelId),
      modelLabel: googleModelId,
      engine: "google_gemini",
    };
  }

  const gatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  if (gatewayKey) {
    const gatewayModel =
      process.env.AI_GATEWAY_MODEL?.trim() || "google/gemini-2.5-flash";
    return {
      model: gatewayModel,
      modelLabel: gatewayModel,
      engine: "ai_gateway",
    };
  }

  return null;
}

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

export async function draftOwnerOutreachWithAI(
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
): Promise<{
  subject: string;
  body: string;
  engine: AiEngine;
  model: string | null;
}> {
  const fallback = draftOwnerOutreach(line, periodLabel);
  const resolved = resolveConfiguredModel();
  if (!line.flagged || !resolved) {
    return { ...fallback, engine: "rule_fallback", model: null };
  }

  const variancePhrase = formatVariancePhrase(
    line.varianceAmount,
    line.variancePct
  );

  try {
    const { output } = await generateText({
      model: resolved.model,
      abortSignal: AbortSignal.timeout(8000),
      output: Output.object({
        schema: z.object({
          subject: z.string(),
          body: z.string(),
        }),
      }),
      prompt: [
        `Draft a concise, professional month-end close email to a cost-centre owner asking for a variance explanation.`,
        `Strict rules:`,
        `- Use the exact figures provided; do NOT invent or alter any numbers.`,
        `- Ask specifically what drove the variance and whether it is one-off, timing/accrual, or recurring.`,
        `- Keep body under 80 words.`,
        ``,
        `Period: ${periodLabel}`,
        `Cost Centre: ${line.costCentre}`,
        `Category: ${line.category}`,
        `Owner: ${line.owner}`,
        `Budget: ${formatINR(line.budget)}`,
        `Actual: ${formatINR(line.actual)}`,
        `Variance: ${variancePhrase}`,
      ].join("\n"),
    });

    if (output?.subject?.trim() && output?.body?.trim()) {
      return {
        subject: output.subject.trim(),
        body: output.body.trim(),
        engine: resolved.engine,
        model: resolved.modelLabel,
      };
    }
  } catch {
    // Fall back deterministically if AI call fails
  }

  return { ...fallback, engine: "rule_fallback", model: null };
}

/**
 * Deterministic fallback reply triage:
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

const aiReplySchema = z.object({
  isSubstantiveExplanation: z
    .boolean()
    .describe(
      "True only if the owner provided a concrete business/accounting reason for the variance. False for OOO, deferrals ('will check later'), vague non-answers, or empty text."
    ),
  classification: z
    .string()
    .describe(
      "Short 2-4 word tag such as 'Timing / Annual Renewal', 'Timing / Deferral', 'Approved Campaign Volume', 'One-Off Hiring Fee', 'Recurring Run-Rate', or 'Needs Follow-up'."
    ),
  triageNote: z
    .string()
    .describe(
      "One concise sentence explaining why the reply is verified or why follow-up is still needed (including any mismatch with the variance direction)."
    ),
  commentary: z
    .string()
    .describe(
      "If isSubstantiveExplanation is true, write one crisp finance controller commentary sentence citing the exact budget, actual, variance, and the owner's stated driver. If false, return exactly 'Pending explanation'."
    ),
});

export async function analyzeReplyWithAI(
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
  rawReply: string
): Promise<AiReplyResult> {
  const cleanedReply = rawReply.replace(/\s+/g, " ").trim();

  if (!line.flagged || !cleanedReply) {
    const analysis = evaluateOwnerReply(cleanedReply);
    return {
      analysis,
      commentary: generateGroundedCommentary(line, analysis),
      engine: "rule_fallback",
      model: null,
      fallbackReason: null,
    };
  }

  const resolved = resolveConfiguredModel();
  if (!resolved) {
    const analysis = evaluateOwnerReply(cleanedReply);
    return {
      analysis,
      commentary: generateGroundedCommentary(line, analysis),
      engine: "rule_fallback",
      model: null,
      fallbackReason:
        "No GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY configured; used deterministic reply rules.",
    };
  }

  const variancePhrase = formatVariancePhrase(
    line.varianceAmount,
    line.variancePct
  );
  const actualStr = formatINR(line.actual);
  const budgetStr = formatINR(line.budget);

  try {
    const { output } = await generateText({
      model: resolved.model,
      abortSignal: AbortSignal.timeout(8000),
      output: Output.object({ schema: aiReplySchema }),
      prompt: [
        `You are a senior finance controller's month-end close assistant.`,
        `Evaluate the cost-centre owner's reply and produce structured close commentary.`,
        `Strict grounding rules:`,
        `1. NEVER invent numbers, vendors, or reasons not explicitly present in the line data or owner's reply.`,
        `2. If the reply is out-of-office (OOO), a deferral ("will check", "get back Monday"), or lacks an actual cost driver, set isSubstantiveExplanation=false and commentary="Pending explanation".`,
        `3. If isSubstantiveExplanation=true, include the exact Actual (${actualStr}), Budget (${budgetStr}), and Variance (${variancePhrase}) in commentary.`,
        ``,
        `Cost Centre: ${line.costCentre}`,
        `Category: ${line.category}`,
        `Owner: ${line.owner}`,
        `Budget: ${budgetStr}`,
        `Actual: ${actualStr}`,
        `Variance: ${variancePhrase}`,
        `Owner Reply: "${cleanedReply}"`,
      ].join("\n"),
    });

    if (!output.isSubstantiveExplanation) {
      return {
        analysis: {
          replyStatus: "pending_explanation",
          triageNote:
            output.triageNote ||
            "Insufficient explanation — held as Pending explanation.",
          classification: output.classification || "Needs Follow-up",
          cleanedReply,
        },
        commentary: "Pending explanation",
        engine: resolved.engine,
        model: resolved.modelLabel,
        fallbackReason: null,
      };
    }

    let finalCommentary = output.commentary.trim();
    if (!finalCommentary.includes(actualStr) || !finalCommentary.includes(budgetStr)) {
      finalCommentary = `${line.category} was ${actualStr} vs. ${budgetStr} budget (${variancePhrase}). ${finalCommentary}`;
    }

    return {
      analysis: {
        replyStatus: "explained",
        triageNote:
          output.triageNote || `Verified via AI (${output.classification}).`,
        classification: output.classification || "Owner Explained",
        cleanedReply,
      },
      commentary: finalCommentary,
      engine: resolved.engine,
      model: resolved.modelLabel,
      fallbackReason: null,
    };
  } catch (err) {
    const analysis = evaluateOwnerReply(cleanedReply);
    return {
      analysis,
      commentary: generateGroundedCommentary(line, analysis),
      engine: "rule_fallback",
      model: null,
      fallbackReason:
        err instanceof Error
          ? `Google AI error (${err.message}); used deterministic fallback.`
          : "Google AI error; used deterministic fallback.",
    };
  }
}

export async function generateExecutiveSummaryWithAI(params: {
  caseTitle: string;
  periodLabel: string;
  totalBudget: number;
  totalActual: number;
  netVariance: number;
  netVariancePct: number;
  lines: EvaluatedVarianceLine[];
}): Promise<{
  summary: string;
  engine: AiEngine;
  model: string | null;
  note: string;
}> {
  const flagged = params.lines.filter((l) => l.flagged);
  const pendingCount = flagged.filter(
    (l) => l.replyStatus === "pending_explanation"
  ).length;
  const explainedCount = flagged.length - pendingCount;

  const fallbackSummary =
    flagged.length === 0
      ? `${params.caseTitle} (${params.periodLabel}) closed with ${formatINR(params.totalActual)} actuals vs. ${formatINR(params.totalBudget)} budget (${formatVariancePhrase(params.netVariance, params.netVariancePct)}) and no flagged variances.`
      : `${params.caseTitle} (${params.periodLabel}) recorded ${formatINR(params.totalActual)} actuals vs. ${formatINR(params.totalBudget)} budget (${formatVariancePhrase(params.netVariance, params.netVariancePct)}). ${flagged.length} variances were flagged: ${explainedCount} explained by owners and ${pendingCount} pending explanation.`;

  const resolved = resolveConfiguredModel();
  if (!resolved || flagged.length === 0) {
    return {
      summary: fallbackSummary,
      engine: "rule_fallback",
      model: null,
      note: resolved
        ? "No flagged items required AI synthesis."
        : "Deterministic summary (set GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY to enable Gemini AI).",
    };
  }

  try {
    const lineBriefs = flagged
      .map(
        (l) =>
          `- ${l.costCentre} ${l.category}: ${formatINR(l.actual)} vs ${formatINR(l.budget)} (${formatVariancePhrase(l.varianceAmount, l.variancePct)}) -> ${l.controllerCommentary}`
      )
      .join("\n");

    const { text } = await generateText({
      model: resolved.model,
      abortSignal: AbortSignal.timeout(8000),
      prompt: [
        `Write a crisp 2-3 sentence executive close summary for a financial controller reviewing ${params.caseTitle} (${params.periodLabel}).`,
        `Total Budget: ${formatINR(params.totalBudget)}, Total Actuals: ${formatINR(params.totalActual)}, Net Variance: ${formatVariancePhrase(params.netVariance, params.netVariancePct)}.`,
        `Flagged items:`,
        lineBriefs,
        ``,
        `Use only the facts above. Call out any items still Pending explanation.`,
      ].join("\n"),
    });

    if (text.trim()) {
      return {
        summary: text.trim(),
        engine: resolved.engine,
        model: resolved.modelLabel,
        note: `Synthesized via ${resolved.modelLabel}.`,
      };
    }
  } catch (err) {
    return {
      summary: fallbackSummary,
      engine: "rule_fallback",
      model: null,
      note:
        err instanceof Error
          ? `Google AI fallback (${err.message}).`
          : "Google AI fallback.",
    };
  }

  return {
    summary: fallbackSummary,
    engine: "rule_fallback",
    model: null,
    note: "Deterministic summary fallback.",
  };
}
