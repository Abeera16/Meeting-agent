# Meeting → Action Pipeline

An AI workflow automation agent that turns a meeting transcript into structured action items, decisions, unresolved questions, agent decisions, escalations, Slack output, and an email summary.

The project now behaves like a real workflow pipeline, not just a summarizer. The backend normalizes structured JSON, fills defaults, detects blockers, and falls back to deterministic parsing when the model output is weak or unavailable.

## What it does

The agent now produces:

1. `summary`
2. `participants`
3. `actionItems` with `task`, `owner`, `dueDate`, `priority`, and `status`
4. `decisions`
5. `unresolvedQuestions`
6. `agentDecisions`
7. `escalations`
8. `slackMessage`
9. `emailDraft`

It also shows totals for action items, decisions, escalations, and high-priority items in the UI.

## Agentic workflow

The pipeline follows this flow:

Meeting Transcript -> Extract Participants -> Extract Decisions -> Extract Action Items -> Assign Owners -> Identify Risks -> Detect Missing Information -> Generate Escalations -> Generate Slack Message -> Generate Email Summary

## Run it

### Windows

Double-click `start.bat`, or run:

```powershell
npm install
npm start
```

### Optional Groq key

Create a `.env` file in the project root if you want Groq-backed analysis:

```env
GROQ_API_KEY=your_key_here
```

If no key is present, the app still runs in offline heuristic mode so the assignment can be demonstrated end to end.

Open http://localhost:3000 in your browser.

## UI sections

- Run Agent: paste a transcript and process it
- Results: view the normalized output, workflow stages, Slack message, and email draft
- Write-Up: review the assignment alignment and architecture summary

## Notes

- The backend never returns `undefined` for user-facing fields.
- Missing owners default to `Unassigned`.
- Missing due dates default to `Not specified`.
- Unresolved questions are rendered as readable text, not objects.
- Escalations include reason, severity, notify target, and recommended action.
