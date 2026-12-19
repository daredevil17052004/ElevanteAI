import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../src/app.js";
import { resetAllDataForTesting } from "../src/services/marketplaceJobRunner.js";
import {
  DEFAULT_VARIANCE_RULE,
  evaluateVarianceRow,
  formatINR,
  parseBudgetActualCsv,
} from "../src/services/varianceEngine.js";
import {
  evaluateOwnerReply,
  generateGroundedCommentary,
} from "../src/services/veraReplyHandler.js";

function readLocalSampleCsv(filename: string): string {
  return fs.readFileSync(
    path.resolve(process.cwd(), "..", "sample-csvs", filename),
    "utf8"
  );
}

describe("Variance Engine (deterministic math)", () => {
  it("calculates Software Spend ₹1,00,000 vs ₹80,000 as ₹20,000 over (+25.0%) and flags it", () => {
    const rows = parseBudgetActualCsv(
      `Cost Centre,Category,Owner,Owner Email,Budget,Actual\nCC-101,Software Spend,Priya Nair,priya@acme.in,"₹80,000","₹1,00,000"`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].budget).toBe(80000);
    expect(rows[0].actual).toBe(100000);

    const evaluated = evaluateVarianceRow(rows[0], DEFAULT_VARIANCE_RULE);
    expect(evaluated.varianceAmount).toBe(20000);
    expect(evaluated.variancePct).toBe(25);
    expect(evaluated.direction).toBe("over");
    expect(evaluated.flagged).toBe(true);
    expect(formatINR(evaluated.varianceAmount)).toBe("₹20,000");
  });

  it("does not flag lines within both absolute and percentage thresholds", () => {
    const rows = parseBudgetActualCsv(
      "Cost Centre,Category,Owner,Budget,Actual\nCC-103,Hardware,Priya Nair,45000,42500"
    );
    const evaluated = evaluateVarianceRow(rows[0], DEFAULT_VARIANCE_RULE);
    expect(evaluated.varianceAmount).toBe(-2500);
    expect(evaluated.variancePct).toBe(-5.6);
    expect(evaluated.flagged).toBe(false);
  });

  it("supports OR vs AND variance rule operators on case-2-growth-marketing.csv", () => {
    const rows = parseBudgetActualCsv(readLocalSampleCsv("case-2-growth-marketing.csv"));
    const orFlagged = rows.filter(
      (r) =>
        evaluateVarianceRow(r, {
          minAbsoluteVariance: 23000,
          minPercentVariance: 22,
          operator: "or",
        }).flagged
    );
    expect(orFlagged.map((r) => r.costCentre)).toEqual(["CC-201", "CC-202", "CC-205"]);

    const andFlagged = rows.filter(
      (r) =>
        evaluateVarianceRow(r, {
          minAbsoluteVariance: 23000,
          minPercentVariance: 22,
          operator: "and",
        }).flagged
    );
    expect(andFlagged.map((r) => r.costCentre)).toEqual(["CC-201"]);
  });
});

describe("Vera-style Reply Handler", () => {
  it("returns Pending explanation when no reply is provided", () => {
    const analysis = evaluateOwnerReply("   ");
    expect(analysis.replyStatus).toBe("pending_explanation");

    const line = {
      costCentre: "CC-202",
      category: "Trade Shows & Events",
      owner: "Rohan Verma",
      budget: 200000,
      actual: 242000,
      varianceAmount: 42000,
      variancePct: 21,
      flagged: true,
    };
    expect(generateGroundedCommentary(line, analysis)).toBe(
      "Pending explanation"
    );
  });

  it("flags OOO or deflection replies as Pending explanation instead of fabricating a reason", () => {
    const analysis = evaluateOwnerReply(
      "OOO until Monday — will check with facilities vendor when I'm back."
    );
    expect(analysis.replyStatus).toBe("pending_explanation");
    expect(analysis.classification).toBe("Needs Follow-up");
  });

  it("grounds commentary strictly in calculated numbers and substantive reply", () => {
    const analysis = evaluateOwnerReply(
      "We paid the annual licence renewal this month."
    );
    expect(analysis.replyStatus).toBe("explained");
    expect(analysis.classification).toBe("Timing / Annual Renewal");

    const commentary = generateGroundedCommentary(
      {
        costCentre: "CC-101",
        category: "Software Spend",
        owner: "Priya Nair",
        budget: 80000,
        actual: 100000,
        varianceAmount: 20000,
        variancePct: 25,
        flagged: true,
      },
      analysis
    );

    expect(commentary).toContain("₹1,00,000");
    expect(commentary).toContain("₹80,000");
    expect(commentary).toContain("₹20,000 over");
    expect(commentary).toContain("We paid the annual licence renewal this month");
  });
});

describe("Month-End Close API (CSV upload, Marketplace job, review, approval, export)", () => {
  const app = createApp();
  const testStoreFile = path.join(
    os.tmpdir(),
    `elevante-close-test-${Date.now()}.json`
  );

  beforeAll(() => {
    process.env.ELEVANTE_STORE_PATH = testStoreFile;
  });

  afterAll(() => {
    delete process.env.ELEVANTE_STORE_PATH;
    if (fs.existsSync(testStoreFile)) {
      fs.unlinkSync(testStoreFile);
    }
  });

  beforeEach(() => {
    resetAllDataForTesting();
  });

  it("runs uploaded Case 1 CSV end-to-end: upload -> reply -> edit -> send back -> approve -> export CSV", async () => {
    const csvText = readLocalSampleCsv("case-1-it-saas.csv");
    const createRes = await request(app).post("/api/jobs").send({
      caseTitle: "IT & SaaS Operations",
      periodLabel: "Nov 2026",
      csvText,
    });
    expect(createRes.status).toBe(201);
    const jobId = createRes.body.job.id as string;
    expect(createRes.body.job.status).toBe("completed");
    expect(createRes.body.job.agentId).toBe("month-end-close-assistant");
    expect(createRes.body.job.outputResult.summary.flaggedCount).toBe(3);
    expect(createRes.body.job.outputResult.summary.pendingExplanationCount).toBe(3);

    // Export must fail with 409 before approval
    const lockedExport = await request(app).get(`/api/jobs/${jobId}/export`);
    expect(lockedExport.status).toBe(409);

    // Apply simulated reply for Software Spend
    const replyRes = await request(app)
      .post(`/api/jobs/${jobId}/replies`)
      .send({
        replies: {
          "cc-101-1": "We paid the annual licence renewal this month.",
        },
      });
    expect(replyRes.status).toBe(200);
    const softwareLine = replyRes.body.job.outputResult.lines.find(
      (l: { id: string }) => l.id === "cc-101-1"
    );
    expect(softwareLine.replyStatus).toBe("explained");
    expect(softwareLine.generatedCommentary).toContain("annual licence renewal");
    expect(replyRes.body.job.outputResult.summary.pendingExplanationCount).toBe(2);

    // Send back requires a note
    const badSendBack = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "send_back",
        controllerName: "Sanjay Mehta",
        reviewNotes: "",
      });
    expect(badSendBack.status).toBe(400);

    // Send back with note
    const sendBackRes = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "send_back",
        controllerName: "Sanjay Mehta",
        reviewNotes: "Confirm remaining two owner replies before close.",
      });
    expect(sendBackRes.status).toBe(200);
    expect(sendBackRes.body.job.outputResult.approval.status).toBe("sent_back");

    // Edit + Approve
    const approveRes = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "approve",
        controllerName: "Sanjay Mehta",
        reviewNotes: "Reviewed and approved for November close pack.",
        lineEdits: {
          "cc-101-1":
            "Software Spend was ₹1,00,000 against ₹80,000 budget (₹20,000 over) due to annual licence renewal; amortize over 12 months.",
        },
      });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.job.outputResult.approval.status).toBe("approved");
    expect(approveRes.body.job.outputResult.approval.approvedBy).toBe("Sanjay Mehta");
    expect(approveRes.body.job.outputResult.approval.approvedAt).toBeTruthy();
    expect(approveRes.body.job.outputResult.approval.correctionsCount).toBe(1);

    // Export succeeds after approval
    const exportRes = await request(app).get(`/api/jobs/${jobId}/export`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers["content-type"]).toContain("text/csv");
    expect(exportRes.text).toContain("Sanjay Mehta");
    expect(exportRes.text).toContain("Software Spend");
    expect(exportRes.text).toContain("amortize over 12 months");
  });

  it("handles uploaded Case 2 missing reply and Case 3 OOO deflection as Pending explanation", async () => {
    const case2Csv = readLocalSampleCsv("case-2-growth-marketing.csv");
    const case2Res = await request(app).post("/api/jobs").send({
      caseTitle: "Growth Marketing",
      periodLabel: "Nov 2026",
      csvText: case2Csv,
    });
    expect(case2Res.status).toBe(201);
    const case2Id = case2Res.body.job.id as string;

    const c2Reply = await request(app)
      .post(`/api/jobs/${case2Id}/replies`)
      .send({
        replies: {
          "cc-201-1": "Increased LinkedIn ABM spend for Q4 enterprise webinar.",
          "cc-202-2": "",
        },
      });
    const tradeShows = c2Reply.body.job.outputResult.lines.find(
      (l: { id: string }) => l.id === "cc-202-2"
    );
    expect(tradeShows.replyStatus).toBe("pending_explanation");
    expect(tradeShows.generatedCommentary).toBe("Pending explanation");

    const case3Csv = readLocalSampleCsv("case-3-people-facilities.csv");
    const case3Res = await request(app).post("/api/jobs").send({
      caseTitle: "People Ops & Facilities",
      periodLabel: "Nov 2026",
      csvText: case3Csv,
    });
    expect(case3Res.status).toBe(201);
    const case3Id = case3Res.body.job.id as string;

    const c3Reply = await request(app)
      .post(`/api/jobs/${case3Id}/replies`)
      .send({
        replies: {
          "cc-302-2":
            "OOO until Monday — will check with facilities vendor when I'm back.",
        },
      });
    const utilities = c3Reply.body.job.outputResult.lines.find(
      (l: { id: string }) => l.id === "cc-302-2"
    );
    expect(utilities.replyStatus).toBe("pending_explanation");
    expect(utilities.generatedCommentary).toBe("Pending explanation");
  });

  it("supports per-line Approve and Send Back actions before unlocking export", async () => {
    const csvText = readLocalSampleCsv("case-1-it-saas.csv");
    const createRes = await request(app).post("/api/jobs").send({
      caseTitle: "Per-Line Review Check",
      periodLabel: "Nov 2026",
      csvText,
    });
    const jobId = createRes.body.job.id as string;

    // Approve first flagged line only -> report stays draft, export stays 409
    const line1Approve = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "approve",
        controllerName: "Sanjay Mehta",
        targetLineId: "cc-101-1",
      });
    expect(line1Approve.status).toBe(200);
    expect(line1Approve.body.job.outputResult.approval.status).toBe("draft");
    expect(
      line1Approve.body.job.outputResult.lines.find(
        (l: { id: string }) => l.id === "cc-101-1"
      ).lineReviewStatus
    ).toBe("approved");

    // Send back second flagged line -> overall status becomes sent_back
    const line2SendBack = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "send_back",
        controllerName: "Sanjay Mehta",
        targetLineId: "cc-102-2",
        reviewNotes: "Need exact cluster shutdown ticket.",
      });
    expect(line2SendBack.status).toBe(200);
    expect(line2SendBack.body.job.outputResult.approval.status).toBe("sent_back");

    // Approve remaining two flagged lines -> report auto-approves and export unlocks
    await request(app).post(`/api/jobs/${jobId}/review`).send({
      action: "approve",
      controllerName: "Sanjay Mehta",
      targetLineId: "cc-102-2",
    });
    const finalApprove = await request(app)
      .post(`/api/jobs/${jobId}/review`)
      .send({
        action: "approve",
        controllerName: "Sanjay Mehta",
        targetLineId: "cc-105-5",
      });
    expect(finalApprove.status).toBe(200);
    expect(finalApprove.body.job.outputResult.approval.status).toBe("approved");

    const exportRes = await request(app).get(`/api/jobs/${jobId}/export`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.text).toContain("Line Review Status");
    expect(finalApprove.body.job.outputResult.executiveSummary).toBeTruthy();
    expect(finalApprove.body.job.outputResult.aiStatus).toBeTruthy();
  });

  it("rehydrates jobSnapshot across serverless cold starts and returns friendly controllerName error", async () => {
    const csvText = readLocalSampleCsv("case-1-it-saas.csv");
    const createRes = await request(app).post("/api/jobs").send({
      caseTitle: "Serverless Rehydrate Check",
      periodLabel: "Nov 2026",
      csvText,
    });
    const createdJob = createRes.body.job;

    // Simulate cold start / different Lambda instance where local store is empty
    resetAllDataForTesting();

    // Empty controllerName returns clean user-friendly error message
    const emptyControllerRes = await request(app)
      .post(`/api/jobs/${createdJob.id}/review`)
      .send({
        action: "approve",
        controllerName: "   ",
        jobSnapshot: createdJob,
      });
    expect(emptyControllerRes.status).toBe(400);
    expect(emptyControllerRes.body.error).toContain("Controller Name");
    expect(emptyControllerRes.body.error).not.toContain("Too small");

    // Replies + Review + POST Export succeed from jobSnapshot
    const replyRes = await request(app)
      .post(`/api/jobs/${createdJob.id}/replies`)
      .send({
        replies: { "cc-101-1": "We paid the annual licence renewal this month." },
        jobSnapshot: createdJob,
      });
    expect(replyRes.status).toBe(200);

    const approveRes = await request(app)
      .post(`/api/jobs/${createdJob.id}/review`)
      .send({
        action: "approve",
        controllerName: "Sanjay Mehta",
        jobSnapshot: replyRes.body.job,
      });
    expect(approveRes.status).toBe(200);

    resetAllDataForTesting();
    const postExport = await request(app)
      .post(`/api/jobs/${createdJob.id}/export`)
      .send({ jobSnapshot: approveRes.body.job });
    expect(postExport.status).toBe(200);
    expect(postExport.headers["content-type"]).toContain("text/csv");

    // PDF export returns 409 when unapproved, and 200 application/pdf after approval
    const lockedPdf = await request(app)
      .post(`/api/jobs/${createdJob.id}/export-pdf`)
      .send({ jobSnapshot: createdJob });
    expect(lockedPdf.status).toBe(409);

    const postPdf = await request(app)
      .post(`/api/jobs/${createdJob.id}/export-pdf`)
      .send({ jobSnapshot: approveRes.body.job });
    expect(postPdf.status).toBe(200);
    expect(postPdf.headers["content-type"]).toContain("application/pdf");
    expect(Buffer.isBuffer(postPdf.body)).toBe(true);
    expect(postPdf.body.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});
