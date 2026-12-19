# Elevante Month-End Close Assistant

A 4-step single-page finance month-end close assistant built around [Elevante's month-end close workflow](https://elevante.ai/workflow-automations.html), reusing the Marketplace backend job-runner architecture (`AI-Marketplace/server`) and Vera-style reply triage.

## Local Sample CSVs

Upload any of these local files in Step 1 (`sample-csvs/` or `sample-budget-actuals.csv`):
- `sample-csvs/case-1-it-saas.csv` — IT & SaaS Operations (includes Software Spend ₹1,00,000 vs ₹80,000)
- `sample-csvs/case-2-growth-marketing.csv` — Growth Marketing & Events
- `sample-csvs/case-3-people-facilities.csv` — People Ops & Facilities
- `sample-budget-actuals.csv` — Dec 2026 Operations & Product close sample

## 4-Step Workflow

1. **1. Upload & Rules**: Upload a Budget & Actuals CSV, configure variance thresholds (`|Variance| >= ₹10,000` or `|%| >= 10%`), and inspect flagged lines calculated deterministically in code.
2. **2. Owner Replies**: Review drafted owner outreach messages, enter simulated replies, and run Vera-style triage (`Explained` vs `Pending explanation` for blank or OOO/deflection replies).
3. **3. Review & Approve**: Edit drafted commentary lines, **Send Back** with required notes, or **Approve Report** (records controller name & timestamp).
4. **4. Export & Impact**: Download the approved CSV report and save/compare measured active working time (including controller review time) and corrections.

## Running Locally

```powershell
cd server
npm.cmd install
npm.cmd run build
npm.cmd start
```

## Running Tests

```powershell
cd server
npm.cmd test
```
