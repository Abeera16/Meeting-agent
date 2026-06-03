require('dotenv').config();

const express = require('express');
const path = require('path');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = (process.env.GROQ_API_KEY || '').trim();
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
const HAS_GROQ_KEY = GROQ_API_KEY && GROQ_API_KEY !== 'paste_your_groq_api_key_here';
const DEFAULT_OWNER = 'Unassigned';
const DEFAULT_DUE_DATE = 'Not specified';

function compact(value) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collapseSpaces(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function safeString(value, fallback = '') {
  if (value == null) return fallback;
  if (typeof value === 'string') return collapseSpaces(value) || fallback;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => safeString(item)).filter(Boolean).join(', ') || fallback;
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return collapseSpaces(value.text) || fallback;
    if (typeof value.task === 'string') return collapseSpaces(value.task) || fallback;
    if (typeof value.decision === 'string') return collapseSpaces(value.decision) || fallback;
    try {
      return collapseSpaces(JSON.stringify(value)) || fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function safeArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  return [value];
}

function uniqueStrings(values) {
  return [...new Set(values.map((value) => collapseSpaces(value)).filter(Boolean))];
}

function normalizePriority(value, text = '') {
  const candidate = String(value || '').toUpperCase();
  if (candidate === 'HIGH' || candidate === 'MEDIUM' || candidate === 'LOW') return candidate;
  const source = text.toLowerCase();
  if (/blocker|urgent|critical|launch|finance|legal|approval|deadline|today|tomorrow|eod|eow|noon|risk|spike|infrastructure|press coverage|hard deadline/.test(source)) {
    return 'HIGH';
  }
  if (/review|follow up|confirm|coordinate|schedule|draft|prepare|plan|next week|soon/.test(source)) {
    return 'MEDIUM';
  }
  return 'LOW';
}

function normalizeStatus(value, text = '') {
  const candidate = String(value || '').toLowerCase();
  if (['blocked', 'open', 'in progress', 'needs-clarification', 'done'].includes(candidate)) return candidate;
  if (candidate === 'in_progress') return 'in progress';
  const source = text.toLowerCase();
  if (/blocker|blocked|waiting on|depends on|approval required|need approval/.test(source)) return 'blocked';
  if (/done|completed|sent|approved|confirmed|live/.test(source)) return 'done';
  if (/need clarification|unclear|need confirm|need confirmation|missing/.test(source)) return 'needs-clarification';
  return 'open';
}

function normalizeDueDate(value, text = '') {
  const candidate = safeString(value, '');
  if (candidate && candidate.toLowerCase() !== 'unclear') return candidate;
  const source = text.toLowerCase();
  const phrases = [
    ['today', 'Today'],
    ['tomorrow', 'Tomorrow'],
    ['end of day', 'End of day'],
    ['eod', 'End of day'],
    ['end of week', 'End of week'],
    ['eow', 'End of week'],
    ['by noon', 'By noon'],
    ['monday', 'Monday'],
    ['tuesday', 'Tuesday'],
    ['wednesday', 'Wednesday'],
    ['thursday', 'Thursday'],
    ['friday', 'Friday']
  ];
  for (const [needle, label] of phrases) {
    if (source.includes(needle)) return label;
  }
  const timeMatch = text.match(/\b(?:by\s*)?(\d{1,2}(?::\d{2})?\s?(?:am|pm))\b/i);
  if (timeMatch) return collapseSpaces(timeMatch[1]);
  return DEFAULT_DUE_DATE;
}

function splitTranscript(transcript) {
  return compact(transcript)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const parsed = line.match(/^\s*(?:\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]\s*)?([A-Za-z][A-Za-z0-9 .,&'()\-\/]{1,80}?)(?:\s*\([^)]+\))?\s*:\s*(.+)$/);
      if (!parsed) return { index, speaker: 'Narrator', text: line, raw: line };
      return { index, speaker: collapseSpaces(parsed[1]), text: collapseSpaces(parsed[2]), raw: line };
    });
}

function looksLikeQuestion(text) {
  const source = text.toLowerCase();
  return /\?|\b(do we|does anyone|what about|what if|can we|could we|how do we|how will we|who will|where are we|should we|is there|are we|any plan|need we|plan if)\b/.test(source);
}

function looksLikeDecision(text) {
  const source = text.toLowerCase();
  return /\b(let's|let us|we'll|we will|we're going to|we are going to|approved|approve it|that's the plan|that's decided|go with|we should do|launching|we need to|proceed|confirm|decided)\b/.test(source);
}

function inferOwner(text, speaker) {
  const source = text.trim();
  const explicit = source.match(/^([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)(?:,)?\s*(?:can you|could you|please|will you|would you)\b/i);
  if (explicit) return collapseSpaces(explicit[1]);

  const direct = source.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b\s*(?:can you|could you|please|will you|would you|should|need to)\b/i);
  if (direct) return collapseSpaces(direct[1]);

  if (/\b(i'll|i will|i can|i am going to|i’m going to|i'll take|i'll do|got it|sure,? i'll|yep,? i'll)\b/i.test(source)) {
    return speaker && speaker !== 'Narrator' ? speaker : DEFAULT_OWNER;
  }

  const teamMatch = source.match(/\b(marketing|finance|legal|ops|operations|dev team|engineering|design|product|security|sales|support)\b/i);
  if (teamMatch) return collapseSpaces(teamMatch[1].replace(/\bdev team\b/i, 'Dev Team'));

  return speaker && speaker !== 'Narrator' ? speaker : DEFAULT_OWNER;
}

function normalizeActionItem(item) {
  const task = safeString(item.task || item.description || item.action || item.summary, 'Untitled action item');
  const owner = safeString(item.owner || item.assignee, DEFAULT_OWNER);
  const dueDate = normalizeDueDate(item.dueDate || item.deadline || item.due, task);
  const priority = normalizePriority(item.priority, `${task} ${item.flag || ''}`);
  const status = normalizeStatus(item.status, `${task} ${item.flag || ''}`);
  const flag = safeString(item.flag || item.note || item.reason, '');
  return { task, owner, dueDate, priority, status, flag };
}

function normalizeDecision(item) {
  return {
    decision: safeString(item.decision || item.summary || item.text, 'Decision not specified'),
    madeBy: safeString(item.madeBy || item.owner || item.author, 'Team'),
    contested: Boolean(item.contested)
  };
}

function normalizeAgentDecision(item) {
  return {
    decision: safeString(item.decision || item.branch || item.action, 'Proceed automatically'),
    reason: safeString(item.reason || item.details || item.note, ''),
    severity: ['Low', 'Medium', 'High'].includes(item.severity) ? item.severity : 'Medium',
    notify: safeString(item.notify || item.escalateTo || item.team || item.owner, 'Meeting Organizer'),
    recommendedAction: safeString(item.recommendedAction || item.nextStep || item.action, 'Review and confirm')
  };
}

function normalizeEscalation(item) {
  return {
    reason: safeString(item.reason || item.note || item.details, 'Escalation required'),
    severity: ['Low', 'Medium', 'High'].includes(item.severity) ? item.severity : 'Medium',
    notify: safeString(item.notify || item.escalateTo || item.team, 'Meeting Organizer'),
    recommendedAction: safeString(item.recommendedAction || item.nextAction || item.action, 'Review and respond')
  };
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  const output = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return output;
}

function extractActionItems(utterances) {
  const cue = /\b(i'll|i will|i can|i am going to|i’m going to|can you|could you|please|need to|we need to|let's|let us|should|must|follow up|chase|draft|review|confirm|approve|coordinate|send|schedule|book|prepare|upgrade|investigate|fix|deploy|launch|reconvene|reach out|provide|finalize)\b/i;
  const items = [];

  for (const utterance of utterances) {
    const text = collapseSpaces(utterance.text);
    if (!text || !cue.test(text)) continue;

    const clauses = text
      .split(/(?<=[.!?])\s+|\s+(?:and|but|so)\s+/i)
      .map((part) => collapseSpaces(part))
      .filter(Boolean);

    for (const clause of clauses) {
      if (!cue.test(clause)) continue;

      const owner = inferOwner(clause, utterance.speaker);
      const dueDate = normalizeDueDate('', clause);
      const priority = normalizePriority('', clause);
      const status = normalizeStatus('', clause);
      const needsOwner = owner === DEFAULT_OWNER;
      const needsDate = dueDate === DEFAULT_DUE_DATE;
      const requiresApproval = /approval|required|sign-off|sign off|review by finance|legal review|needs finance|needs legal/i.test(clause);
      const dependency = /depends on|blocked by|once .* approves|after .* approval|if .* happens/i.test(clause);
      const notes = [];
      if (needsOwner) notes.push('Missing owner');
      if (needsDate) notes.push('Missing deadline');
      if (requiresApproval) notes.push('Approval required');
      if (dependency) notes.push('Dependency detected');

      items.push({
        task: clause.replace(/^[-•]\s*/, ''),
        owner,
        dueDate,
        priority,
        status: requiresApproval || dependency ? 'blocked' : status,
        flag: notes.join(' · ')
      });
    }
  }

  return uniqueBy(items, (item) => `${item.task.toLowerCase()}|${item.owner.toLowerCase()}|${item.dueDate.toLowerCase()}`);
}

function extractDecisions(utterances) {
  return uniqueBy(
    utterances
      .filter((utterance) => looksLikeDecision(utterance.text))
      .map((utterance) => ({
        decision: collapseSpaces(utterance.text),
        madeBy: utterance.speaker && utterance.speaker !== 'Narrator' ? utterance.speaker : 'Team',
        contested: /\b(but|however|might|maybe|if|unless|push|concern|not sure|doesn't work|won't|could be a problem)\b/i.test(utterance.text)
      })),
    (item) => `${item.decision.toLowerCase()}|${item.madeBy.toLowerCase()}`
  );
}

function extractUnresolvedQuestions(utterances) {
  return uniqueStrings(
    utterances
      .filter((utterance) => looksLikeQuestion(utterance.text))
      .map((utterance) => (utterance.speaker && utterance.speaker !== 'Narrator' ? `${utterance.speaker}: ${collapseSpaces(utterance.text)}` : collapseSpaces(utterance.text)))
  );
}

function extractParticipants(utterances, actionItems, decisions) {
  const values = [
    ...utterances.map((item) => item.speaker),
    ...actionItems.map((item) => item.owner),
    ...decisions.map((item) => item.madeBy)
  ];
  return uniqueStrings(values).filter((value) => value && value !== DEFAULT_OWNER && value !== 'Team' && value !== 'Narrator');
}

function detectTopics(transcript) {
  const source = transcript.toLowerCase();
  const matches = [];
  const rules = [
    ['finance', 'Finance'],
    ['legal', 'Legal'],
    ['security', 'Security'],
    ['infrastructure', 'Infrastructure'],
    ['cdn', 'Infrastructure'],
    ['launch', 'Launch'],
    ['pricing', 'Pricing'],
    ['sales', 'Sales'],
    ['support', 'Support'],
    ['design', 'Design'],
    ['ops', 'Operations']
  ];

  for (const [needle, label] of rules) {
    if (source.includes(needle)) matches.push(label);
  }
  return uniqueStrings(matches);
}

function notifyTarget(reason, item) {
  const source = `${reason} ${item?.task || ''} ${item?.owner || ''}`.toLowerCase();
  if (/finance/.test(source)) return 'Finance';
  if (/legal/.test(source)) return 'Legal';
  if (/security/.test(source)) return 'Security';
  if (/infrastructure|cdn|ops|operations|deploy|launch/.test(source)) return 'Engineering / Ops';
  if (/missing owner|unassigned/.test(source)) return 'Meeting Organizer';
  if (/deadline|date/.test(source)) return 'Meeting Organizer';
  if (/sales/.test(source)) return 'Sales';
  return item?.owner && item.owner !== DEFAULT_OWNER ? item.owner : 'Meeting Organizer';
}

function assignSeverity(reason, priority = 'MEDIUM') {
  const source = reason.toLowerCase();
  if (priority === 'HIGH' || /blocker|critical|security|legal|finance approval|required before launch|hard deadline/.test(source)) return 'High';
  if (/missing owner|missing deadline|approval required|dependency|risk|clarification/.test(source)) return 'Medium';
  return 'Low';
}

function buildAgentDecisions(actionItems, decisions, transcript) {
  const decisionsOut = [];
  const topics = detectTopics(transcript);

  for (const item of actionItems) {
    const flags = [];
    if (item.owner === DEFAULT_OWNER) flags.push('Missing owner');
    if (item.dueDate === DEFAULT_DUE_DATE) flags.push('Missing deadline');
    if (item.priority === 'HIGH') flags.push('High priority');
    if (/approval|required|sign-off|sign off/i.test(`${item.flag} ${item.task}`)) flags.push('Approval required');
    if (/depends on|blocked|dependency/i.test(`${item.flag} ${item.task}`)) flags.push('Dependency detected');
    if (/finance|legal|security|infrastructure|cdn|press coverage|pricing/i.test(item.task.toLowerCase())) flags.push('Domain review required');

    if (!flags.length) {
      decisionsOut.push({
        decision: 'Proceed automatically',
        reason: item.task,
        severity: 'Low',
        notify: item.owner,
        recommendedAction: `Execute ${item.task.toLowerCase()}`
      });
      continue;
    }

    const reason = flags.join(' · ');
    decisionsOut.push({
      decision: flags.includes('Approval required') || flags.includes('Dependency detected') || flags.includes('High priority') ? 'Escalate or request clarification' : 'Request clarification',
      reason,
      severity: assignSeverity(reason, item.priority),
      notify: notifyTarget(reason, item),
      recommendedAction: flags.includes('Missing owner')
        ? 'Assign a clear owner before execution'
        : flags.includes('Missing deadline')
          ? 'Confirm a specific due date'
          : flags.includes('Approval required')
            ? 'Obtain approval before proceeding'
            : 'Review the dependency and unblock the task'
    });
  }

  for (const decision of decisions) {
    if (!decision.contested) continue;
    decisionsOut.push({
      decision: 'Escalate contested decision',
      reason: decision.decision,
      severity: 'Medium',
      notify: decision.madeBy || 'Meeting Organizer',
      recommendedAction: 'Confirm the final call with stakeholders'
    });
  }

  if (topics.includes('Finance')) {
    decisionsOut.push({
      decision: 'Route finance-related items',
      reason: 'Finance approval required',
      severity: 'Medium',
      notify: 'Finance',
      recommendedAction: 'Obtain pricing approval before launch'
    });
  }

  return uniqueBy(decisionsOut, (item) => `${item.decision.toLowerCase()}|${item.reason.toLowerCase()}|${item.notify.toLowerCase()}`);
}

function buildEscalations(actionItems, agentDecisions) {
  const escalations = [];

  for (const item of actionItems) {
    const reasons = [];
    if (item.owner === DEFAULT_OWNER) reasons.push('Missing owner');
    if (item.dueDate === DEFAULT_DUE_DATE) reasons.push('Missing deadline');
    if (/approval|required|blocked|dependency|risk|finance|legal|security|infrastructure/i.test(`${item.flag} ${item.task}`)) reasons.push('Approval or blocker detected');

    if (!reasons.length && item.priority !== 'HIGH') continue;

    const reason = reasons.length ? reasons.join(' · ') : `${item.priority} priority item requires attention`;
    escalations.push({
      reason,
      severity: assignSeverity(reason, item.priority),
      notify: notifyTarget(reason, item),
      recommendedAction: item.owner === DEFAULT_OWNER
        ? 'Assign an owner before work begins'
        : item.dueDate === DEFAULT_DUE_DATE
          ? 'Confirm the deadline with the requester'
          : 'Review the blocker and proceed when approved'
    });
  }

  for (const decision of agentDecisions) {
    if (decision.severity === 'Low') continue;
    escalations.push({
      reason: decision.reason,
      severity: decision.severity,
      notify: decision.notify,
      recommendedAction: decision.recommendedAction
    });
  }

  return uniqueBy(escalations, (item) => `${item.reason.toLowerCase()}|${item.notify.toLowerCase()}`);
}

function buildSummary({ meetingType, org, actionItems, decisions, escalations }) {
  const prefix = [meetingType || 'General Meeting', org ? `for ${org}` : ''].filter(Boolean).join(' ');
  const escalationNote = escalations.length ? ` ${escalations.length} escalation${escalations.length === 1 ? '' : 's'} require human review.` : ' No escalations were required.';
  return `${prefix || 'The meeting'} produced ${actionItems.length} action item${actionItems.length === 1 ? '' : 's'} and ${decisions.length} decision${decisions.length === 1 ? '' : 's'}.${escalationNote}`;
}

function buildWorkflow(actionItems, decisions, escalations, participants) {
  return [
    { stage: 'Extract Participants', status: 'done', detail: `${participants.length} participant${participants.length === 1 ? '' : 's'}` },
    { stage: 'Extract Decisions', status: 'done', detail: `${decisions.length} decision${decisions.length === 1 ? '' : 's'}` },
    { stage: 'Extract Action Items', status: 'done', detail: `${actionItems.length} action item${actionItems.length === 1 ? '' : 's'}` },
    { stage: 'Assign Owners', status: 'done', detail: `${actionItems.filter((item) => item.owner !== DEFAULT_OWNER).length} assigned` },
    { stage: 'Identify Risks', status: 'done', detail: `${escalations.length} escalation${escalations.length === 1 ? '' : 's'}` },
    { stage: 'Detect Missing Info', status: 'done', detail: `${actionItems.filter((item) => item.owner === DEFAULT_OWNER || item.dueDate === DEFAULT_DUE_DATE).length} gaps` },
    { stage: 'Generate Slack Message', status: 'done', detail: 'Ready' },
    { stage: 'Generate Email Summary', status: 'done', detail: 'Ready' }
  ];
}

function buildSlackMessage(result) {
  const actionLines = result.actionItems.slice(0, 5).map((item) => `• ${item.task} (${item.owner} · ${item.dueDate} · ${item.priority})`);
  const decisionLines = result.decisions.slice(0, 4).map((item) => `• ${item.decision}`);
  const escalationLines = result.escalations.slice(0, 4).map((item) => `• ${item.reason} -> ${item.notify}`);

  return [
    '*Meeting Summary*',
    result.summary,
    '',
    '*Action Items*',
    ...(actionLines.length ? actionLines : ['• None identified']),
    '',
    '*Decisions*',
    ...(decisionLines.length ? decisionLines : ['• None recorded']),
    '',
    '*Escalations*',
    ...(escalationLines.length ? escalationLines : ['• None']),
    '',
    `*High Priority:* ${result.highPriorityCount}`
  ].join('\n');
}

function buildEmailDraft(result, org) {
  const lines = [];
  lines.push(`Hi ${org || 'team'},`);
  lines.push('');
  lines.push('Here is the meeting follow-up summary.');
  lines.push('');
  lines.push('Summary:');
  lines.push(result.summary);
  lines.push('');
  lines.push('Action items:');
  if (result.actionItems.length) {
    for (const item of result.actionItems) {
      lines.push(`- ${item.task} | Owner: ${item.owner} | Due: ${item.dueDate} | Priority: ${item.priority} | Status: ${item.status}`);
    }
  } else {
    lines.push('- None identified');
  }
  lines.push('');
  lines.push('Decisions:');
  if (result.decisions.length) {
    for (const item of result.decisions) {
      lines.push(`- ${item.decision} (${item.madeBy}${item.contested ? ', contested' : ''})`);
    }
  } else {
    lines.push('- None recorded');
  }
  lines.push('');
  lines.push('Escalations:');
  if (result.escalations.length) {
    for (const item of result.escalations) {
      lines.push(`- ${item.reason} | Notify: ${item.notify} | Severity: ${item.severity}`);
    }
  } else {
    lines.push('- None');
  }
  lines.push('');
  lines.push('Best,');
  lines.push('Meeting-to-Action Pipeline');
  return lines.join('\n');
}

function buildHeuristicAnalysis({ transcript, org, meetingType }) {
  const utterances = splitTranscript(transcript);
  const actionItems = extractActionItems(utterances);
  const decisions = extractDecisions(utterances);
  const unresolvedQuestions = extractUnresolvedQuestions(utterances);
  const participants = extractParticipants(utterances, actionItems, decisions);
  const agentDecisions = buildAgentDecisions(actionItems, decisions, transcript);
  const escalations = buildEscalations(actionItems, agentDecisions);
  const summary = buildSummary({ meetingType, org, actionItems, decisions, escalations });

  const result = {
    summary,
    meetingType: meetingType || 'General Meeting',
    participants,
    actionItems,
    decisions,
    unresolvedQuestions,
    agentDecisions,
    escalations,
    slackMessage: '',
    emailSubject: `${meetingType || 'Meeting'} follow-up for ${org || 'the team'}`,
    emailDraft: '',
    emailBody: '',
    source: 'heuristic',
    mode: 'offline'
  };

  result.highPriorityCount = actionItems.filter((item) => item.priority === 'HIGH').length;
  result.workflow = buildWorkflow(actionItems, decisions, escalations, participants);
  result.totals = {
    actions: actionItems.length,
    decisions: decisions.length,
    escalations: escalations.length,
    highPriority: result.highPriorityCount
  };
  result.slackMessage = buildSlackMessage(result);
  result.emailDraft = buildEmailDraft(result, org);
  result.emailBody = result.emailDraft;
  return result;
}

function extractJsonPayload(content) {
  const cleaned = String(content || '').replace(/```json|```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('Agent returned malformed JSON.');
  }
}

function buildGroqPrompt(transcript, org, meetingType) {
  return `You are an autonomous meeting workflow agent. Return ONLY valid JSON and nothing else.

You must perform the full workflow:
Meeting Transcript -> Extract Participants -> Extract Decisions -> Extract Action Items -> Assign Owners -> Identify Risks -> Detect Missing Information -> Generate Escalations -> Generate Slack Message -> Generate Email Summary

Return exactly this JSON shape:
{
  "summary": "string",
  "meetingType": "string",
  "participants": ["string"],
  "actionItems": [
    {
      "task": "string",
      "owner": "string",
      "dueDate": "string",
      "priority": "HIGH|MEDIUM|LOW",
      "status": "open|blocked|needs-clarification|done",
      "flag": "string"
    }
  ],
  "decisions": [
    {
      "decision": "string",
      "madeBy": "string",
      "contested": false
    }
  ],
  "unresolvedQuestions": ["string"],
  "agentDecisions": [
    {
      "decision": "string",
      "reason": "string",
      "severity": "Low|Medium|High",
      "notify": "string",
      "recommendedAction": "string"
    }
  ],
  "escalations": [
    {
      "reason": "string",
      "severity": "Low|Medium|High",
      "notify": "string",
      "recommendedAction": "string"
    }
  ],
  "slackMessage": "string",
  "emailSubject": "string",
  "emailDraft": "string"
}

Rules:
- Never use undefined, null, or empty objects when text is expected.
- Use "Unassigned" for missing owners.
- Use "Not specified" for missing due dates.
- Extract action items, commitments, blockers, dependencies, approvals, and risks.
- If finance approval is required, escalate to Finance.
- If legal review is required, escalate to Legal.
- If infrastructure changes are needed, mark them high priority.
- If owner is missing, escalate to the Meeting Organizer.
- If deadline is missing, request clarification.
- Slack output must be concise and bullet based.
- Email draft must be formal and complete for ${org || 'the team'}.

Meeting type: ${meetingType || 'General Meeting'}
Organization: ${org || 'the team'}

Transcript:
${transcript}`;
}

async function callGroq(transcript, org, meetingType) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.1,
      max_tokens: 2200,
      messages: [
        { role: 'system', content: buildGroqPrompt(transcript, org, meetingType) },
        { role: 'user', content: 'Extract the meeting workflow JSON now.' }
      ]
    })
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || `Groq API error: HTTP ${response.status}`);
  }

  const data = await response.json();
  return extractJsonPayload(data.choices?.[0]?.message?.content || '');
}

function normalizeResultShape(raw, fallback) {
  const actionItems = safeArray(raw.actionItems).map(normalizeActionItem);
  const decisions = safeArray(raw.decisions).map(normalizeDecision);
  const unresolvedQuestions = uniqueStrings(safeArray(raw.unresolvedQuestions).map((item) => safeString(item, '')));
  const agentDecisions = safeArray(raw.agentDecisions).map(normalizeAgentDecision);
  const escalations = safeArray(raw.escalations).map(normalizeEscalation);
  const participants = uniqueStrings(safeArray(raw.participants).map((item) => safeString(item, ''))).filter(Boolean);

  const result = {
    summary: safeString(raw.summary, fallback.summary),
    meetingType: safeString(raw.meetingType, fallback.meetingType),
    participants: participants.length ? participants : fallback.participants,
    actionItems: actionItems.length ? actionItems : fallback.actionItems,
    decisions: decisions.length ? decisions : fallback.decisions,
    unresolvedQuestions: unresolvedQuestions.length ? unresolvedQuestions : fallback.unresolvedQuestions,
    agentDecisions: agentDecisions.length ? agentDecisions : fallback.agentDecisions,
    escalations: escalations.length ? escalations : fallback.escalations,
    slackMessage: safeString(raw.slackMessage, fallback.slackMessage),
    emailSubject: safeString(raw.emailSubject, fallback.emailSubject),
    emailDraft: safeString(raw.emailDraft || raw.emailBody, fallback.emailDraft),
    emailBody: safeString(raw.emailBody || raw.emailDraft, fallback.emailDraft),
    source: raw.source || fallback.source || 'groq',
    mode: 'llm'
  };

  result.highPriorityCount = result.actionItems.filter((item) => item.priority === 'HIGH').length;
  result.workflow = buildWorkflow(result.actionItems, result.decisions, result.escalations, result.participants);
  result.totals = {
    actions: result.actionItems.length,
    decisions: result.decisions.length,
    escalations: result.escalations.length,
    highPriority: result.highPriorityCount
  };
  if (!result.slackMessage) result.slackMessage = buildSlackMessage(result);
  if (!result.emailDraft) result.emailDraft = buildEmailDraft(result, safeString(raw.org, 'the team'));
  if (!result.emailBody) result.emailBody = result.emailDraft;
  return result;
}

app.post('/api/analyze', async (req, res) => {
  const transcript = safeString(req.body?.transcript, '');
  const org = safeString(req.body?.org, 'the team');
  const meetingType = safeString(req.body?.meetingType, 'General Meeting');

  if (!transcript || transcript.trim().length < 50) {
    return res.status(400).json({ error: 'Transcript too short or missing.' });
  }

  const fallback = buildHeuristicAnalysis({ transcript, org, meetingType });

  try {
    if (!HAS_GROQ_KEY) {
      return res.json({ ...fallback, source: 'heuristic', mode: 'offline' });
    }

    const modelResult = await callGroq(transcript, org, meetingType);
    const normalized = normalizeResultShape(modelResult, fallback);
    normalized.org = org;
    normalized.meetingType = normalized.meetingType || meetingType;
    return res.json(normalized);
  } catch (err) {
    console.error('Analyze pipeline error:', err.message);
    return res.json({ ...fallback, source: 'heuristic', mode: 'fallback', error: err.message });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, mode: HAS_GROQ_KEY ? 'llm' : 'heuristic', model: GROQ_MODEL });
});

function startServer(port) {
  const server = app.listen(port, () => {
    const actualPort = server.address().port;
    console.log(`\n✅  Meeting Action Pipeline running at http://localhost:${actualPort}`);
    console.log(`   Primary model: ${GROQ_MODEL}`);
    console.log(`   Mode: ${HAS_GROQ_KEY ? 'Groq-backed' : 'heuristic fallback (no API key detected)'}`);
    if (actualPort !== Number(port)) {
      console.log(`   Requested port ${port} was busy, switched to ${actualPort}`);
    }
    console.log('   API key loaded from .env when available\n');
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      const nextPort = Number(port) + 1;
      console.warn(`Port ${port} is busy, trying ${nextPort}...`);
      startServer(nextPort);
      return;
    }

    console.error('Server startup failed:', err.message);
    process.exit(1);
  });

  return server;
}

startServer(PORT);
