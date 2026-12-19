import { Router } from "express";
import { z } from "zod";
import { buildApprovedCloseCsv } from "../services/csvExporter.js";
import {
  applyOwnerRepliesToJob,
  getCloseJob,
  listBenchmarks,
  listCloseJobs,
  reviewCloseJob,
  runMarketplaceCloseJob,
  saveBenchmarkRun,
} from "../services/marketplaceJobRunner.js";

const router = Router();

const createJobSchema = z.object({
  caseId: z.string().nullable().optional(),
  caseTitle: z.string().min(1).optional(),
  periodLabel: z.string().min(1).optional(),
  csvText: z.string().min(1, "Please upload a Budget & Actuals CSV file."),
  rule: z
    .object({
      minAbsoluteVariance: z.number().nonnegative().optional(),
      minPercentVariance: z.number().nonnegative().optional(),
      operator: z.enum(["or", "and"]).optional(),
    })
    .optional(),
});

const repliesSchema = z.object({
  replies: z.record(z.string(), z.string()),
});

const reviewSchema = z.object({
  action: z.enum(["edit", "approve", "send_back"]),
  controllerName: z.string().min(1),
  reviewNotes: z.string().optional(),
  lineEdits: z.record(z.string(), z.string()).optional(),
  targetLineId: z.string().optional(),
});

const benchmarkSchema = z.object({
  caseId: z.string().min(1),
  caseTitle: z.string().min(1),
  manualActiveSeconds: z.number().nonnegative(),
  manualCorrections: z.number().int().nonnegative(),
  manualNotes: z.string(),
  assistedActiveSeconds: z.number().nonnegative(),
  assistedReviewSeconds: z.number().nonnegative(),
  assistedCorrections: z.number().int().nonnegative(),
  assistedNotes: z.string(),
  source: z.enum(["measured_demo", "live_user_run"]),
  recordedAt: z.string().optional(),
});

router.get("/jobs", (_req, res) => {
  res.json({ jobs: listCloseJobs() });
});

router.get("/jobs/:id", (req, res, next) => {
  try {
    const job = getCloseJob(req.params.id);
    res.json({ job });
  } catch (err) {
    next(err);
  }
});

router.post("/jobs", async (req, res, next) => {
  try {
    const body = createJobSchema.parse(req.body);
    const job = await runMarketplaceCloseJob({
      caseId: body.caseId ?? null,
      caseTitle: body.caseTitle ?? "Uploaded Month-End Close CSV",
      periodLabel: body.periodLabel ?? "Nov 2026",
      csvText: body.csvText,
      rule: body.rule,
    });

    res.status(201).json({ job });
  } catch (err) {
    next(err);
  }
});

router.post("/jobs/:id/replies", async (req, res, next) => {
  try {
    const body = repliesSchema.parse(req.body);
    const job = await applyOwnerRepliesToJob(req.params.id, body.replies);
    res.json({ job });
  } catch (err) {
    next(err);
  }
});

router.post("/jobs/:id/review", (req, res, next) => {
  try {
    const body = reviewSchema.parse(req.body);
    const job = reviewCloseJob(req.params.id, body);
    res.json({ job });
  } catch (err) {
    next(err);
  }
});

router.get("/jobs/:id/export", (req, res, next) => {
  try {
    const job = getCloseJob(req.params.id);
    const { filename, csvContent } = buildApprovedCloseCsv(job);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.status(200).send(csvContent);
  } catch (err) {
    next(err);
  }
});

router.get("/benchmarks", (_req, res) => {
  res.json({ benchmarks: listBenchmarks() });
});

router.post("/benchmarks", (req, res, next) => {
  try {
    const body = benchmarkSchema.parse(req.body);
    const benchmarks = saveBenchmarkRun({
      ...body,
      recordedAt: body.recordedAt ?? new Date().toISOString(),
    });
    res.status(201).json({ benchmarks });
  } catch (err) {
    next(err);
  }
});

export default router;
