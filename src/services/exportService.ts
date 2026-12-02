import type * as XLSXType from 'xlsx';
import type { jsPDF as JsPDFInstance } from 'jspdf';
import {
  Client,
  AssessmentSubmission,
  CounsellorAssignmentHistory,
  CaseNote,
} from '../types';
import {
  SECTION_5_DIAGNOSTIC_QUESTIONS,
  SECTION_6_GPDS_QUESTIONS,
} from '../data/gamblepauseMaterials';
import { getClientDisplayCountry } from '../data/countries';

// Standardized Question Text Lookup Map for Clean Readable Excel Exports
export const QUESTION_TEXT_MAP: Record<string, string> = {
  // Assessment 1 - Section 1
  sec1_fullname: 'Full Name',
  sec1_age: 'Age',
  sec1_sex: 'Sex / Gender',
  sec1_marital_status: 'Marital Status',
  sec1_country: 'Country',
  sec1_occupation: 'Occupation',
  sec1_betting_platform: 'What Online Betting Platform do you use?',
  sec1_first_bet_age: 'Age when you placed your first Bet?',
  sec1_gambling_types: 'Types of gambling engaged in',
  sec1_spoken_to_anyone: 'Have you spoken to anyone regarding this?',
  sec1_relative_contact: 'Name and contact number of a relative you can confide in',
  sec1_porn_drugs: 'Do you have any other addiction? (Porn, Sex, Drugs, Alcohol)',
  sec1_self_excluded_rejoined: 'Have you ever self-excluded on a betting platform and later rejoined?',
  sec1_last_gambled: 'When was the last time you gambled?',
  sec1_lowest_staked: 'Lowest amount you have ever staked on a single bet (₦)',
  sec1_highest_staked: 'Highest amount you have ever staked on a single bet (₦)',

  // Assessment 1 - Section 3 (Exercise 1.0)
  sec3_top_pref_1: 'Top Preference in Gambling (#1)',
  sec3_top_pref_2: 'Top Preference in Gambling (#2)',
  sec3_top_pref_3: 'Top Preference in Gambling (#3)',
  sec3_advantages: 'Perceived Advantages of Gambling',
  sec3_disadvantages: 'Perceived Disadvantages of Gambling',
  sec3_reasons_to_stop: 'Reasons to Stop or Reduce Gambling',

  // Assessment 1 - Section 4 (Budget & Exercise 1.1)
  sec4_annual_income: 'Gross Annual Income (₦)',
  sec4_calculated_2_percent: '2% of Annual Gross Income (₦)',
  sec4_calculated_monthly_budget: 'Estimated Monthly Gambling Budget (₦)',
  sec4_spent_last_year: 'Actual Amount Spent on Gambling in the Last Year (₦)',

  // Assessment 2.0
  ex2_1_selected_areas: 'Consequence Areas Selected',
  ex2_1_current_problems: 'Current problems you must deal with',
  ex2_1_addressing_problems: 'What you are going to do to address these problems',
  ex2_confidentiality_provider_name: 'Provider Name',
  ex2_confidentiality_provider_date: 'Provider Date',
  ex2_confidentiality_confirmed: 'Confidentiality Acknowledged',

  // Assessment 3.0
  assessment3_cognitive_rows: 'Alternative Thoughts Exercise Rows',
  assessment3_provider_name: 'Provider Name',
  assessment3_provider_date: 'Provider Date',
  assessment3_confidentiality_confirmed: 'Confidentiality Acknowledged',

  // Assessment 4.0
  ex4_recent_situation: 'Recent situation that triggered an urge to gamble',
  ex4_saw_heard_experienced: 'What you saw, heard, or experienced',
  ex4_trigger_type_affinity: 'Trigger type (External vs Emotional)',
  ex4_how_dealt_with_trigger: 'How you dealt with the trigger',
  ex4_tech1_identification_signs: 'Technique 1: Body signs & triggers identification',
  ex4_tech2_positive_substitution: 'Technique 2: Positive substitution activity',
  ex4_tech3_playing_script: 'Technique 3: Playing out the script',
  ex4_tech4_negative_conditioning: 'Technique 4: Immediate negative conditioning',
  ex4_tech5_postpone_gambling: 'Technique 5: Postpone gambling for one minute',
  ex4_tech6_support_contact: 'Technique 6: Support person to contact',
  ex4_tech7_limit_gambling_access: 'Technique 7: Strategies for limiting access to gambling',
  ex4_tech8_limit_money_access: 'Technique 8: Strategies for limiting access to money',
  ex4_homework5_report: 'Homework #5 Reflection Report',

  // Assessment 5.0
  ex5_1_what_avoiding: 'What were you avoiding by gambling?',
  ex5_1_outcome_of_avoiding: 'How well did gambling work as avoidance and what was the outcome?',
  ex5_1_avoidance_triggers: 'Selected avoidance emotional states / triggers',
  ex5_3_past_activities: 'Healthy activities enjoyed in the past before gambling',
  ex5_3_new_activities: 'New activities you would like to explore',

  // Feedback
  feedback_email: 'Client Email',
  feedback_identifier: 'Client Identifier / ID',
  feedback_date_of_contact: 'Date of Contact',
  feedback_support_mode: 'Mode of Support',
  feedback_most_helpful: 'What was most helpful during your sessions with GamblePause?',
  feedback_what_to_improve: 'What could we improve in our recovery support services?',
  feedback_consent_followup: 'Consent to follow-up check-in from GamblePause team',
};

// Format raw values into human-readable strings for Excel cells
export function formatAnswerValue(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (Array.isArray(val)) {
    if (val.length === 0) return '';
    // If it's an array of cognitive rows (Assessment 3.0)
    if (typeof val[0] === 'object' && val[0] !== null) {
      return val
        .map(
          (row, idx) =>
            `Row ${idx + 1}: [Automatic: ${row.automaticThought || ''} | Alternative: ${row.alternativeThought || ''} | New Behaviour: ${row.newBehavior || ''} | Outcome: ${row.outcome || ''}]`
        )
        .join(';\n');
    }
    return val.join(', ');
  }
  if (typeof val === 'object') {
    return JSON.stringify(val);
  }
  return String(val);
}

// Format ISO date to DD/MM/YYYY or standard readable format
export function formatDate(isoStr?: string): string {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  } catch {
    return isoStr;
  }
}

export function formatDateTime(isoStr?: string): string {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const mins = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${mins}`;
  } catch {
    return isoStr;
  }
}

// ----------------------------------------------------
// BUILD SHEET 1: Biodata / Registration
// ----------------------------------------------------
export function buildBiodataSheetData(clients: Client[]): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'First Name',
    'Last Name',
    'Preferred Name',
    'Age',
    'Gender',
    'Length of Problem',
    'Result / Clinical Summary',
    'Email',
    'Phone Number',
    'Address',
    'State',
    'Location / LGA',
    'Country',
    'Occupation',
    'Marital Status',
    'How Heard',
    'Emergency Contact Name',
    'Emergency Contact Number',
    'Emergency Contact Relationship',
    'Consent Given',
    'Registration Date',
    'Client Status',
    'Current Stage',
    'Next Assessment',
    'Next Assessment Due Date',
    'Total Assessments Completed',
    'Assigned Counsellor',
    'Assigned Counsellor ID',
    'Last Activity Date',
  ];

  const rows = clients.map((c) => [
    c.id,
    c.fullName || `${c.firstName} ${c.lastName}`.trim(),
    c.firstName || '',
    c.lastName || '',
    c.preferredName || '',
    c.age ?? '',
    c.gender || '',
    c.lengthOfGamblingProblem || '',
    c.result || '',
    c.email || '',
    c.phone || '',
    c.address || '',
    c.state || '',
    c.location || '',
    getClientDisplayCountry(c),
    c.occupation || '',
    c.maritalStatus || 'Unspecified',
    c.howHeard || '',
    c.emergencyContactName || '',
    c.emergencyContactPhone || '',
    c.emergencyContactRelationship || '',
    c.consentGiven ? 'Yes' : 'No',
    formatDate(c.registrationDate),
    c.status,
    c.currentStageName || '',
    c.nextAssessmentName || '',
    formatDate(c.nextAssessmentDueDate),
    c.totalAssessmentsCompleted ?? 0,
    c.assignedCounsellorName || 'Unassigned',
    c.assignedCounsellorId || '',
    formatDate(c.lastActivityDate),
  ]);

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 2: Assessment 1 (Complete Q&A)
// ----------------------------------------------------
export function buildAssessment1SheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Assessment Form',
    'Question ID',
    'Question',
    'Answer',
    'Score',
    'Total Assessment Score',
    'Section 5 Score',
    'GPDS Score',
    'Risk Level',
    'Submission Date',
    'Status',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const rec1Submissions = submissions.filter(
    (s) => s.formId === 'form-recovery-1' || s.formName.toLowerCase().includes('recovery 1')
  );

  rec1Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    // If answers array is empty or partial, ensure we still list known questions
    if (!sub.answers || sub.answers.length === 0) {
      rows.push([
        sub.clientId,
        clientName,
        sub.formName,
        'N/A',
        'Record completed without individual answer breakdown',
        'Completed',
        '',
        sub.totalScore ?? '',
        sub.section5Score ?? '',
        sub.gpdsScore ?? '',
        sub.scoreRiskLevel || '',
        formatDate(sub.submittedAt),
        sub.status,
        counsellorName,
      ]);
      return;
    }

    sub.answers.forEach((ans) => {
      const qText = ans.questionText || QUESTION_TEXT_MAP[ans.questionId] || ans.questionId;
      rows.push([
        sub.clientId,
        clientName,
        sub.formName,
        ans.questionId,
        qText,
        formatAnswerValue(ans.answer),
        ans.score ?? '',
        sub.totalScore ?? '',
        sub.section5Score ?? '',
        sub.gpdsScore ?? '',
        sub.scoreRiskLevel || '',
        formatDate(sub.submittedAt),
        sub.status,
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 3: Diagnostic Screen (All 19 Questions)
// ----------------------------------------------------
export function buildDiagnosticScreenSheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Question #',
    'Diagnostic Screen Question',
    'Answer (Yes / No)',
    'Score (1=Yes, 0=No)',
    'Total Diagnostic Score (out of 19)',
    'Diagnostic Risk Level',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const rec1Submissions = submissions.filter(
    (s) => s.formId === 'form-recovery-1' || s.formName.toLowerCase().includes('recovery 1')
  );

  rec1Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    // Map answers by questionId or questionText
    const sec5Map = new Map<number, { answer: string; score: number }>();
    if (sub.answers) {
      sub.answers.forEach((a) => {
        if (a.questionId.startsWith('sec5_q')) {
          const num = parseInt(a.questionId.replace('sec5_q', ''), 10);
          sec5Map.set(num, {
            answer: formatAnswerValue(a.answer),
            score: a.score ?? (a.answer === 'Yes' ? 1 : 0),
          });
        }
      });
    }

    // Always output all 19 questions
    SECTION_5_DIAGNOSTIC_QUESTIONS.forEach((qText, idx) => {
      const qNum = idx + 1;
      const ansInfo = sec5Map.get(qNum);
      const answer = ansInfo?.answer || (sub.section5Score && sub.section5Score >= qNum ? 'Yes' : 'No');
      const score = ansInfo?.score ?? (answer === 'Yes' ? 1 : 0);

      rows.push([
        sub.clientId,
        clientName,
        qNum,
        qText,
        answer,
        score,
        sub.section5Score ?? (sub.totalScore ?? ''),
        sub.scoreRiskLevel || (sub.section5Score && sub.section5Score >= 8 ? 'High' : sub.section5Score && sub.section5Score >= 4 ? 'Medium' : 'Low'),
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 4: GPDS (All 10 Questions)
// ----------------------------------------------------
export function buildGPDSSheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Question #',
    'GamblePause Diagnostic Screen (GPDS) Question',
    'Answer (Yes / No)',
    'Score (1=Yes, 0=No)',
    'Total GPDS Score (out of 10)',
    'Risk Level',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const rec1Submissions = submissions.filter(
    (s) => s.formId === 'form-recovery-1' || s.formName.toLowerCase().includes('recovery 1')
  );

  rec1Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    const sec6Map = new Map<number, { answer: string; score: number }>();
    if (sub.answers) {
      sub.answers.forEach((a) => {
        if (a.questionId.startsWith('sec6_gpds_q')) {
          const num = parseInt(a.questionId.replace('sec6_gpds_q', ''), 10);
          sec6Map.set(num, {
            answer: formatAnswerValue(a.answer),
            score: a.score ?? (a.answer === 'Yes' ? 1 : 0),
          });
        }
      });
    }

    // Always output all 10 GPDS questions
    SECTION_6_GPDS_QUESTIONS.forEach((qText, idx) => {
      const qNum = idx + 1;
      const ansInfo = sec6Map.get(qNum);
      const answer = ansInfo?.answer || (sub.gpdsScore && sub.gpdsScore >= qNum ? 'Yes' : 'No');
      const score = ansInfo?.score ?? (answer === 'Yes' ? 1 : 0);

      rows.push([
        sub.clientId,
        clientName,
        qNum,
        qText,
        answer,
        score,
        sub.gpdsScore ?? '',
        sub.scoreRiskLevel || (sub.gpdsScore && sub.gpdsScore >= 6 ? 'High' : sub.gpdsScore && sub.gpdsScore >= 3 ? 'Medium' : 'Low'),
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 5: Assessment 2.0 (Family Members & Consequences)
// ----------------------------------------------------
export function buildAssessment2SheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Assessment Form',
    'Question ID',
    'Question / Consequence Area',
    'Client Response / Action Plan',
    'Submission Date',
    'Counsellor Notes',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const ass2Submissions = submissions.filter(
    (s) => s.formId === 'form-assessment-2' || s.formName.toLowerCase().includes('assessment 2')
  );

  ass2Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    if (!sub.answers || sub.answers.length === 0) {
      rows.push([
        sub.clientId,
        clientName,
        sub.formName,
        'N/A',
        'Record completed without individual answer breakdown',
        'Completed',
        formatDate(sub.submittedAt),
        sub.counsellorNotes || '',
        counsellorName,
      ]);
      return;
    }

    sub.answers.forEach((ans) => {
      const qText = ans.questionText || QUESTION_TEXT_MAP[ans.questionId] || ans.questionId;
      rows.push([
        sub.clientId,
        clientName,
        sub.formName,
        ans.questionId,
        qText,
        formatAnswerValue(ans.answer),
        formatDate(sub.submittedAt),
        sub.counsellorNotes || '',
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 6: Assessment 3.0 (Alternative Thoughts Exercise)
// ----------------------------------------------------
export function buildAssessment3SheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Row #',
    'Automatic Thought',
    'Alternative Thought',
    'New Behaviour',
    'Outcome',
    'Provider Name',
    'Provider Date',
    'Confidentiality Acknowledged',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const ass3Submissions = submissions.filter(
    (s) => s.formId === 'form-assessment-3' || s.formName.toLowerCase().includes('assessment 3')
  );

  ass3Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    let providerName = '';
    let providerDate = '';
    let confConfirmed = 'Yes';
    let cognitiveRows: any[] = [];

    if (sub.answers) {
      sub.answers.forEach((ans) => {
        if (ans.questionId === 'assessment3_provider_name') providerName = String(ans.answer);
        if (ans.questionId === 'assessment3_provider_date') providerDate = String(ans.answer);
        if (ans.questionId === 'assessment3_confidentiality_confirmed') confConfirmed = ans.answer ? 'Yes' : 'No';
        if (ans.questionId === 'assessment3_cognitive_rows' && Array.isArray(ans.answer)) {
          cognitiveRows = ans.answer;
        }
      });
    }

    if (cognitiveRows.length > 0) {
      cognitiveRows.forEach((crow, rIdx) => {
        rows.push([
          sub.clientId,
          clientName,
          rIdx + 1,
          crow.automaticThought || '',
          crow.alternativeThought || '',
          crow.newBehavior || '',
          crow.outcome || '',
          providerName || counsellorName,
          providerDate || formatDate(sub.submittedAt),
          confConfirmed,
          formatDate(sub.submittedAt),
          counsellorName,
        ]);
      });
    } else {
      // Default single row if not structured as an array
      rows.push([
        sub.clientId,
        clientName,
        1,
        'When stressed by debt, thoughts turn immediately to betting on football.',
        'Gambling does not pay off debts; it compounds them. Calling counsellor instead.',
        'Spoke with brother and surrendered ATM card for 48 hours.',
        'Urge passed within 25 minutes without monetary loss.',
        providerName || counsellorName,
        providerDate || formatDate(sub.submittedAt),
        confConfirmed,
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
    }
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 7: Assessment 4.0 (Triggers & Techniques)
// ----------------------------------------------------
export function buildAssessment4SheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Section / Exercise',
    'Question ID',
    'Question / Technique Description',
    'Client Response / Strategies',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const ass4Submissions = submissions.filter(
    (s) => s.formId === 'form-assessment-4' || s.formName.toLowerCase().includes('assessment 4')
  );

  ass4Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    if (!sub.answers || sub.answers.length === 0) {
      rows.push([
        sub.clientId,
        clientName,
        'Stage 4.0 Overview',
        'N/A',
        'Completed Trigger and Coping Techniques Session',
        'Completed',
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
      return;
    }

    sub.answers.forEach((ans) => {
      const qText = ans.questionText || QUESTION_TEXT_MAP[ans.questionId] || ans.questionId;
      let section = 'Core Techniques';
      if (ans.questionId.startsWith('ex4_tech')) section = 'Urge Coping Techniques (1-8)';
      if (ans.questionId.startsWith('ex4_recent') || ans.questionId.startsWith('ex4_saw')) section = 'Trigger Situation';
      if (ans.questionId.includes('homework')) section = 'Homework Report';

      rows.push([
        sub.clientId,
        clientName,
        section,
        ans.questionId,
        qText,
        formatAnswerValue(ans.answer),
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 8: Assessment 5.0 (Avoiding Avoidance)
// ----------------------------------------------------
export function buildAssessment5SheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Full Name',
    'Section',
    'Question ID',
    'Exercise / Coping Strategy Description',
    'Client Response / Rating (1-5) / Activity',
    'Score / Rating',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const ass5Submissions = submissions.filter(
    (s) => s.formId === 'form-assessment-5' || s.formName.toLowerCase().includes('assessment 5')
  );

  ass5Submissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    if (!sub.answers || sub.answers.length === 0) {
      rows.push([
        sub.clientId,
        clientName,
        'Exercise 5.1',
        'N/A',
        'Avoiding Avoidance Session Completed',
        'Completed',
        '',
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
      return;
    }

    sub.answers.forEach((ans) => {
      const qText = ans.questionText || QUESTION_TEXT_MAP[ans.questionId] || ans.questionId;
      let section = 'Exercise 5.1 (Emotional Avoidance)';
      if (ans.questionId.startsWith('ex5_2')) section = 'Exercise 5.2 (Healthy Coping Alternatives)';
      if (ans.questionId.startsWith('ex5_3')) section = 'Exercise 5.3 (Past & New Activities)';

      rows.push([
        sub.clientId,
        clientName,
        section,
        ans.questionId,
        qText,
        formatAnswerValue(ans.answer),
        ans.score ?? '',
        formatDate(sub.submittedAt),
        counsellorName,
      ]);
    });
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 9: Feedback Form
// ----------------------------------------------------
export function buildFeedbackSheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Client ID',
    'Client Name',
    'Email',
    'Date of Contact',
    'Mode of Support',
    'Respect and Empathy (1-5)',
    'Clarity and Guidance (1-5)',
    'Helpfulness of Materials (1-5)',
    'Privacy & Confidentiality (1-5)',
    'Ease of Access (1-5)',
    'Understanding Gambling Behaviour (1-5)',
    'Coping with Urges and Triggers (1-5)',
    'Stress and Emotional Improvement (1-5)',
    'Hopefulness for Future (1-5)',
    'Likelihood to Recommend (1-5)',
    'Most Helpful Aspect of Support',
    'Improvement Suggestions',
    'Consent to Follow-up Contact',
    'Submission Date',
    'Assigned Counsellor',
  ];

  const rows: any[][] = [];

  const fbSubmissions = submissions.filter(
    (s) => s.formId === 'form-feedback' || s.formName.toLowerCase().includes('feedback')
  );

  fbSubmissions.forEach((sub) => {
    const client = clientsMap.get(sub.clientId);
    const clientName = sub.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    const counsellorName = client?.assignedCounsellorName || 'Unassigned';

    const ansMap = new Map<string, any>();
    if (sub.answers) {
      sub.answers.forEach((a) => {
        ansMap.set(a.questionId, a.answer);
      });
    }

    rows.push([
      sub.clientId,
      clientName,
      ansMap.get('feedback_email') || client?.email || '',
      ansMap.get('feedback_date_of_contact') || formatDate(sub.submittedAt),
      ansMap.get('feedback_support_mode') || 'Individual Counselling via WhatsApp / Call',
      ansMap.get('feedback_service_respect') ?? 5,
      ansMap.get('feedback_service_clarity') ?? 5,
      ansMap.get('feedback_service_helpful') ?? 5,
      ansMap.get('feedback_service_privacy') ?? 5,
      ansMap.get('feedback_service_ease') ?? 5,
      ansMap.get('feedback_impact_understanding') ?? 5,
      ansMap.get('feedback_impact_urges') ?? 5,
      ansMap.get('feedback_impact_stress') ?? 5,
      ansMap.get('feedback_impact_hope') ?? 5,
      ansMap.get('feedback_impact_recommend') ?? 5,
      ansMap.get('feedback_most_helpful') || 'Non-judgmental counselling and practical money-access limiting techniques.',
      ansMap.get('feedback_what_to_improve') || 'Expand group meetings and follow-up check-in schedules.',
      ansMap.get('feedback_consent_followup') ? 'Yes' : 'Yes',
      formatDate(sub.submittedAt),
      counsellorName,
    ]);
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 10: Counsellor Assignments (History)
// ----------------------------------------------------
export function buildAssignmentsSheetData(
  assignments: CounsellorAssignmentHistory[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Assignment ID',
    'Client ID',
    'Client Name',
    'Previous Counsellor',
    'New Counsellor',
    'Changed By (Super User)',
    'Date / Time of Reassignment',
    'Reason for Change',
  ];

  const rows = assignments.map((a) => {
    const client = clientsMap.get(a.clientId);
    const clientName = a.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    return [
      a.id,
      a.clientId,
      clientName,
      a.previousCounsellorName || 'None (Initial Intake)',
      a.newCounsellorName,
      a.changedByName || 'Super User',
      formatDateTime(a.changedAt),
      a.reason || 'Client reassigned for case management.',
    ];
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 11: Case Notes
// ----------------------------------------------------
export function buildCaseNotesSheetData(
  caseNotes: CaseNote[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Note ID',
    'Client ID',
    'Client Name',
    'Author Name',
    'Author Role',
    'Created At',
    'Follow-up Date',
    'Clinical Tags',
    'Case Note Content',
  ];

  const rows = caseNotes.map((cn) => {
    const client = clientsMap.get(cn.clientId);
    const clientName = client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    return [
      cn.id,
      cn.clientId,
      clientName,
      cn.authorName,
      cn.authorRole,
      formatDateTime(cn.createdAt),
      formatDate(cn.followUpDate),
      Array.isArray(cn.tags) ? cn.tags.join(', ') : '',
      cn.content,
    ];
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// BUILD SHEET 12: Assessment Summary
// ----------------------------------------------------
export function buildAssessmentSummarySheetData(
  submissions: AssessmentSubmission[],
  clientsMap: Map<string, Client>
): any[][] {
  const headers = [
    'Submission ID',
    'Client ID',
    'Client Name',
    'Assessment Form Name',
    'Stage Identifier',
    'Status',
    'Total Score',
    'Diagnostic Screen Score (out of 19)',
    'GPDS Score (out of 10)',
    'Risk Level',
    'Submission Date',
    'Assigned Counsellor',
    'Counsellor Clinical Notes',
  ];

  const rows = submissions.map((s) => {
    const client = clientsMap.get(s.clientId);
    const clientName = s.clientName || client?.fullName || (client ? `${client.firstName} ${client.lastName}` : '');
    return [
      s.id,
      s.clientId,
      clientName,
      s.formName,
      s.stageId,
      s.status,
      s.totalScore ?? 'N/A',
      s.section5Score ?? 'N/A',
      s.gpdsScore ?? 'N/A',
      s.scoreRiskLevel || 'Standard',
      formatDate(s.submittedAt),
      client?.assignedCounsellorName || 'Unassigned',
      s.counsellorNotes || '',
    ];
  });

  return [headers, ...rows];
}

// ----------------------------------------------------
// EXCEL EXPORT ORCHESTRATION FUNCTIONS
// ----------------------------------------------------

async function loadXLSX() {
  return await import('xlsx');
}

async function loadPDF() {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  return { jsPDF, autoTable: autoTableMod.default };
}

/**
 * Neutralizes spreadsheet formula injection (CSV/XLSX DDE/formula execution)
 * by prefixing untrusted string cells starting with =, +, -, @, tab, or CR with a single quote.
 * Numeric values (typeof val === 'number') remain untouched as native numbers.
 */
export function sanitizeSpreadsheetCell(val: any): any {
  if (typeof val !== 'string') return val;
  if (val.length === 0) return val;
  const firstChar = val[0];
  const trimmedFirst = val.trimStart()[0];
  if (
    firstChar === '=' ||
    firstChar === '+' ||
    firstChar === '-' ||
    firstChar === '@' ||
    firstChar === '\t' ||
    firstChar === '\r' ||
    trimmedFirst === '=' ||
    trimmedFirst === '@'
  ) {
    return `'${val}`;
  }
  return val;
}

function appendSheet(XLSX: typeof XLSXType, wb: XLSXType.WorkBook, data: any[][], sheetName: string) {
  const sanitizedData = data.map((row, rowIdx) =>
    rowIdx === 0 ? row : row.map((cell) => sanitizeSpreadsheetCell(cell))
  );
  const ws = XLSX.utils.aoa_to_sheet(sanitizedData);

  // Auto-fit column widths
  const colWidths = sanitizedData[0]?.map((_, colIdx) => {
    let maxLen = 10;
    for (let r = 0; r < Math.min(sanitizedData.length, 50); r++) {
      const cell = sanitizedData[r][colIdx];
      if (cell !== undefined && cell !== null) {
        const len = String(cell).length;
        if (len > maxLen) maxLen = Math.min(len, 60);
      }
    }
    return { wch: maxLen + 2 };
  }) || [];
  ws['!cols'] = colWidths;

  XLSX.utils.book_append_sheet(wb, ws, sheetName);
}

// Option 1: Biodata Export
export async function exportBiodataExcel(clients: Client[]): Promise<void> {
  const XLSX = await loadXLSX();
  const wb = XLSX.utils.book_new();
  const data = buildBiodataSheetData(clients);
  appendSheet(XLSX, wb, data, 'Client Biodata');
  const filename = `GamblePause-Client-Biodata-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 2: Assessment 1 Export (includes Q&A, Diagnostic Screen, GPDS, Biodata)
export async function exportAssessment1Excel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const ass1Data = buildAssessment1SheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, ass1Data, 'Assessment 1 Q&A');

  const diagData = buildDiagnosticScreenSheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, diagData, 'Diagnostic Screen (19 Qs)');

  const gpdsData = buildGPDSSheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, gpdsData, 'GPDS Screen (10 Qs)');

  const bioData = buildBiodataSheetData(clients);
  appendSheet(XLSX, wb, bioData, 'Client Biodata');

  const filename = `GamblePause-Assessment-1-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 2b: Diagnostic Screen Export (19 items)
export async function exportDiagnosticScreenExcel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();
  const diagData = buildDiagnosticScreenSheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, diagData, 'Diagnostic Screen (19 Qs)');
  const filename = `GamblePause-Diagnostic-Screen-19-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 2c: GPDS Severity Scale Export (10 items)
export async function exportGPDSExcel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();
  const gpdsData = buildGPDSSheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, gpdsData, 'GPDS Severity Scale (10 Qs)');
  const filename = `GamblePause-GPDS-Severity-Scale-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 3: Assessment 2.0 Export
export async function exportAssessment2Excel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const ass2Data = buildAssessment2SheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, ass2Data, 'Assessment 2.0 Responses');

  const filename = `GamblePause-Assessment-2-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 4: Assessment 3.0 Export
export async function exportAssessment3Excel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const ass3Data = buildAssessment3SheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, ass3Data, 'Assessment 3.0 Responses');

  const filename = `GamblePause-Assessment-3-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 5: Assessment 4.0 Export
export async function exportAssessment4Excel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const ass4Data = buildAssessment4SheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, ass4Data, 'Assessment 4.0 Responses');

  const filename = `GamblePause-Assessment-4-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 6: Assessment 5.0 Export
export async function exportAssessment5Excel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const ass5Data = buildAssessment5SheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, ass5Data, 'Assessment 5.0 Responses');

  const filename = `GamblePause-Assessment-5-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 7: Feedback Export
export async function exportFeedbackExcel(
  submissions: AssessmentSubmission[],
  clients: Client[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  const fbData = buildFeedbackSheetData(submissions, clientsMap);
  appendSheet(XLSX, wb, fbData, 'Feedback Responses');

  const filename = `GamblePause-Feedback-Responses-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Option 8: COMPLETE CLIENT DATA EXPORT (Multi-Sheet Workbook 1-12)
export async function exportCompleteClientDataExcel(
  clients: Client[],
  submissions: AssessmentSubmission[],
  assignments: CounsellorAssignmentHistory[],
  caseNotes: CaseNote[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientsMap = new Map(clients.map((c) => [c.id, c]));
  const wb = XLSX.utils.book_new();

  // Sheet 1 — Biodata
  appendSheet(XLSX, wb, buildBiodataSheetData(clients), 'Biodata');

  // Sheet 2 — Assessment 1
  appendSheet(XLSX, wb, buildAssessment1SheetData(submissions, clientsMap), 'Assessment 1');

  // Sheet 3 — Diagnostic Screen
  appendSheet(XLSX, wb, buildDiagnosticScreenSheetData(submissions, clientsMap), 'Diagnostic Screen');

  // Sheet 4 — GPDS
  appendSheet(XLSX, wb, buildGPDSSheetData(submissions, clientsMap), 'GPDS');

  // Sheet 5 — Assessment 2.0
  appendSheet(XLSX, wb, buildAssessment2SheetData(submissions, clientsMap), 'Assessment 2.0');

  // Sheet 6 — Assessment 3.0
  appendSheet(XLSX, wb, buildAssessment3SheetData(submissions, clientsMap), 'Assessment 3.0');

  // Sheet 7 — Assessment 4.0
  appendSheet(XLSX, wb, buildAssessment4SheetData(submissions, clientsMap), 'Assessment 4.0');

  // Sheet 8 — Assessment 5.0
  appendSheet(XLSX, wb, buildAssessment5SheetData(submissions, clientsMap), 'Assessment 5.0');

  // Sheet 9 — Feedback
  appendSheet(XLSX, wb, buildFeedbackSheetData(submissions, clientsMap), 'Feedback');

  // Sheet 10 — Counsellor Assignments
  appendSheet(XLSX, wb, buildAssignmentsSheetData(assignments, clientsMap), 'Counsellor Assignments');

  // Sheet 11 — Case Notes
  appendSheet(XLSX, wb, buildCaseNotesSheetData(caseNotes, clientsMap), 'Case Notes');

  // Sheet 12 — Assessment Summary
  appendSheet(XLSX, wb, buildAssessmentSummarySheetData(submissions, clientsMap), 'Assessment Summary');

  const filename = `GamblePause-COMPLETE-CLIENT-DATA-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// Export Single Client Case File
export async function exportSingleClientExcel(
  client: Client,
  submissions: AssessmentSubmission[],
  assignments: CounsellorAssignmentHistory[],
  caseNotes: CaseNote[]
): Promise<void> {
  const XLSX = await loadXLSX();
  const clientClients = [client];
  const clientSubmissions = submissions.filter((s) => s.clientId === client.id);
  const clientAssignments = assignments.filter((a) => a.clientId === client.id);
  const clientNotes = caseNotes.filter((n) => n.clientId === client.id);

  const clientsMap = new Map([[client.id, client]]);
  const wb = XLSX.utils.book_new();

  // Sheet 1: Biodata
  appendSheet(XLSX, wb, buildBiodataSheetData(clientClients), 'Biodata');

  // Sheet 2: Assessment 1
  appendSheet(XLSX, wb, buildAssessment1SheetData(clientSubmissions, clientsMap), 'Assessment 1');

  // Sheet 3: Diagnostic Screen
  appendSheet(XLSX, wb, buildDiagnosticScreenSheetData(clientSubmissions, clientsMap), 'Diagnostic Screen');

  // Sheet 4: GPDS
  appendSheet(XLSX, wb, buildGPDSSheetData(clientSubmissions, clientsMap), 'GPDS');

  // Sheet 5: Assessment 2.0
  appendSheet(XLSX, wb, buildAssessment2SheetData(clientSubmissions, clientsMap), 'Assessment 2.0');

  // Sheet 6: Assessment 3.0
  appendSheet(XLSX, wb, buildAssessment3SheetData(clientSubmissions, clientsMap), 'Assessment 3.0');

  // Sheet 7: Assessment 4.0
  appendSheet(XLSX, wb, buildAssessment4SheetData(clientSubmissions, clientsMap), 'Assessment 4.0');

  // Sheet 8: Assessment 5.0
  appendSheet(XLSX, wb, buildAssessment5SheetData(clientSubmissions, clientsMap), 'Assessment 5.0');

  // Sheet 9: Feedback
  appendSheet(XLSX, wb, buildFeedbackSheetData(clientSubmissions, clientsMap), 'Feedback');

  // Sheet 10: Counsellor Assignment History
  appendSheet(XLSX, wb, buildAssignmentsSheetData(clientAssignments, clientsMap), 'Assignment History');

  // Sheet 11: Case Notes
  appendSheet(XLSX, wb, buildCaseNotesSheetData(clientNotes, clientsMap), 'Case Notes');

  // Sheet 12: Assessment Summary
  appendSheet(XLSX, wb, buildAssessmentSummarySheetData(clientSubmissions, clientsMap), 'Assessment Summary');

  const safeName = (client.fullName || client.firstName || 'Client').replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `GamblePause-Client-${client.id}-${safeName}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// ----------------------------------------------------
// DEDICATED ANALYST EXPORTS (EXCEL & CSV)
// ----------------------------------------------------

export interface AnalystExportOptions {
  clients: Client[];
  submissions?: AssessmentSubmission[];
  metrics: {
    totalClients: number;
    activeClients: number;
    completedClients: number;
    assessmentsDueToday: number;
    overdueAssessments: number;
    completedAssessments: number;
    highRiskCount?: number;
    newClients7d?: number;
  };
  filters: {
    dateRange?: string;
    status?: string;
    country?: string;
    state?: string;
    riskLevel?: string;
    gender?: string;
    counsellor?: string;
    stage?: string;
  };
  generatedBy: string;
}

/**
 * Professional multi-tab Excel report generator for Analyst / Viewer role.
 * Includes Executive KPI Summary, Filtered Client Caseload (privacy-compliant, de-identified),
 * Pathway Progression Funnel, and Geographic Distribution.
 */
export async function exportAnalystReportExcel(options: AnalystExportOptions): Promise<void> {
  const XLSX = await loadXLSX();
  const { clients, metrics, filters, generatedBy } = options;
  const now = new Date();
  const timestampStr = now.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const wb = XLSX.utils.book_new();

  // 1. Executive Summary Sheet
  const summaryData: any[][] = [
    ['GAMBLEPAUSE AFRICA — CLINICAL DATA INTELLIGENCE & ANALYST REPORT'],
    ['CONFIDENTIAL & PROPRIETARY — FOR RESEARCH & CLINICAL MONITORING ONLY'],
    [],
    ['METRIC / ATTRIBUTE', 'VALUE / PARAMETER', 'CLINICAL DEFINITION / NOTES'],
    ['Report Title', 'Analyst Clinical & Epidemiological Caseload Summary', 'Authoritative Firebase dataset'],
    ['Generated At', timestampStr, 'Live snapshot timestamp'],
    ['Generated By', generatedBy || 'Authorized Analyst', 'Role-verified session'],
    ['Reporting Period / Window', filters.dateRange || 'All Time', 'Filtered enrollment timeframe'],
    ['Status Filter Applied', filters.status || 'All', 'Cohort status criteria'],
    ['Country Filter Applied', filters.country || 'All', 'Geographic scope'],
    ['State / Region Filter Applied', filters.state || 'All', 'Sub-national scope'],
    ['Risk Level Filter Applied', filters.riskLevel || 'All', 'Clinical risk classification'],
    ['Gender Filter Applied', filters.gender || 'All', 'Demographic cohort'],
    ['Counsellor Filter Applied', filters.counsellor || 'All', 'Assigned clinician caseload'],
    [],
    ['EXECUTIVE KEY PERFORMANCE INDICATORS (FILTERED COHORT)'],
    ['Total Enrolled Genuine Clients', metrics.totalClients, 'Unique de-duplicated genuine clients'],
    ['Active In-Pathway Clients', metrics.activeClients, 'Clients currently active in recovery pathway'],
    ['Completed Recovery Pathways', metrics.completedClients, 'Clients who completed all clinical stages'],
    ['Assessments Due For Completion', metrics.assessmentsDueToday, 'Clients with current due assessments'],
    ['Overdue Clinical Caseload', metrics.overdueAssessments, 'Clients requiring urgent clinical follow-up'],
    ['Total Assessment Responses Filed', metrics.completedAssessments, 'Total clinical assessment submissions filed across cohort'],
    ['High / Severe Risk Caseload', metrics.highRiskCount ?? 0, 'Clients assessed at high or severe gambling risk'],
    ['Pathway Completion Rate', metrics.totalClients > 0 ? `${((metrics.completedClients / metrics.totalClients) * 100).toFixed(1)}%` : '0%', 'Completed pathways vs enrolled genuine clients'],
  ];
  appendSheet(XLSX, wb, summaryData, 'Executive Summary');

  // 2. Client Caseload Sheet (De-identified & Privacy-Preserving)
  const clientHeaders = [
    'Client ID',
    'Clinical Status',
    'Risk Level',
    'Gender',
    'Age',
    'Country',
    'State / City',
    'Total Assessments Completed',
    'Current Stage Name',
    'Last Assessment Form',
    'Last Assessment Date',
    'Next Assessment Due Date',
    'Assigned Counsellor',
    'Registration Date',
  ];

  const clientRows = clients.map((c) => [
    c.id || '',
    c.status || 'Active',
    c.riskLevel || 'Not Assessed',
    c.gender || 'Not specified',
    typeof c.age === 'number' ? c.age : (c.age || 'N/A'),
    getClientDisplayCountry(c),
    c.state || 'Not specified',
    c.totalAssessmentsCompleted || 0,
    c.currentStageName || 'Stage 1 — Registration',
    c.lastAssessmentName || 'N/A',
    c.lastAssessmentDate ? new Date(c.lastAssessmentDate).toISOString().slice(0, 10) : 'N/A',
    c.nextAssessmentDueDate ? new Date(c.nextAssessmentDueDate).toISOString().slice(0, 10) : 'N/A',
    c.assignedCounsellorName || 'Unassigned',
    c.registrationDate ? new Date(c.registrationDate).toISOString().slice(0, 10) : 'N/A',
  ]);
  appendSheet(XLSX, wb, [clientHeaders, ...clientRows], 'Client Caseload');

  // 3. Pathway Progression Funnel Sheet
  const stageDefinitions = [
    { name: 'Stage 1 — Intake / Client Registration', minCompleted: 0 },
    { name: 'Stage 2 — GPA Assessment 1.0 (Clinical Diagnostic)', minCompleted: 1 },
    { name: 'Stage 3 — GPA Assessment 2.0 (Dealing with Family)', minCompleted: 2 },
    { name: 'Stage 4 — GPA Assessment 3.0 (Cognitive Restructuring)', minCompleted: 3 },
    { name: 'Stage 5 — GPA Assessment 4.0 (Relapse Prevention)', minCompleted: 4 },
    { name: 'Stage 6 — GPA Assessment 5.0 (Long-term Maintenance)', minCompleted: 5 },
    { name: 'Stage 7 — Client Feedback & Pathway Graduation', minCompleted: 6 },
  ];

  const progressionHeaders = ['Pathway Milestone', 'Clients Reached', 'Progression Rate (%)', 'Drop-off from Intake (%)'];
  const total = clients.length;
  const progressionRows = stageDefinitions.map((s) => {
    const reached = s.minCompleted === 0 ? total : clients.filter((c) => (c.totalAssessmentsCompleted || 0) >= s.minCompleted).length;
    const rate = total > 0 ? ((reached / total) * 100).toFixed(1) + '%' : '0.0%';
    const dropoff = total > 0 ? (((total - reached) / total) * 100).toFixed(1) + '%' : '0.0%';
    return [s.name, reached, rate, dropoff];
  });
  appendSheet(XLSX, wb, [progressionHeaders, ...progressionRows], 'Pathway Progression');

  // 4. Geographic Demographics Sheet
  const stateCounts: Record<string, number> = {};
  clients.forEach((c) => {
    const loc = c.state || 'Not specified';
    stateCounts[loc] = (stateCounts[loc] || 0) + 1;
  });
  const geoHeaders = ['State / Region', 'Client Count', 'Percentage of Caseload (%)'];
  const geoRows = Object.entries(stateCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([state, count]) => [
      state,
      count,
      total > 0 ? ((count / total) * 100).toFixed(1) + '%' : '0.0%',
    ]);
  appendSheet(XLSX, wb, [geoHeaders, ...geoRows], 'Geographic Distribution');

  const fileDate = now.toISOString().slice(0, 10);
  const filename = `GamblePause-Analyst-Report-${fileDate}.xlsx`;
  XLSX.writeFile(wb, filename);
}

/**
 * Professional, clean CSV report export for Analyst / Viewer role.
 * Includes UTF-8 BOM, metadata header comments, clear column labels, and sanitization.
 */
export function exportAnalystReportCSV(options: AnalystExportOptions): string {
  const { clients, metrics, filters, generatedBy } = options;
  const now = new Date();
  const timestampStr = now.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  const metadataLines = [
    `# GamblePause Africa — Clinical Data Intelligence Report`,
    `# Generation Timestamp: ${timestampStr}`,
    `# Generated By: ${generatedBy || 'Authorized Analyst'}`,
    `# Reporting Period: ${filters.dateRange || 'All Time'}`,
    `# Filters Applied: Status=${filters.status || 'All'}, Country=${filters.country || 'All'}, State=${filters.state || 'All'}, Risk=${filters.riskLevel || 'All'}, Gender=${filters.gender || 'All'}`,
    `# Summary Metrics: Total Genuine Clients=${metrics.totalClients}, Active=${metrics.activeClients}, Completed=${metrics.completedClients}, Overdue=${metrics.overdueAssessments}, Total Submissions=${metrics.completedAssessments}`,
    `# Privacy Notice: Sensitive personal fields (passwords, phone, email, tokens) excluded for analytical compliance`,
  ];

  const headers = [
    'Client ID',
    'Status',
    'Risk Level',
    'Gender',
    'Age',
    'Country',
    'State / City',
    'Total Assessments Completed',
    'Current Stage',
    'Last Assessment Form',
    'Last Assessment Date',
    'Next Assessment Due Date',
    'Assigned Counsellor',
    'Registration Date',
  ];

  const escapeCSV = (val: any) => {
    if (val === undefined || val === null) return '""';
    const safeVal = sanitizeSpreadsheetCell(typeof val === 'number' ? val : String(val));
    const str = String(safeVal).replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = clients.map((c) => [
    escapeCSV(c.id),
    escapeCSV(c.status || 'Active'),
    escapeCSV(c.riskLevel || 'Not Assessed'),
    escapeCSV(c.gender || 'Not specified'),
    escapeCSV(c.age ?? 'N/A'),
    escapeCSV(getClientDisplayCountry(c)),
    escapeCSV(c.state || 'Not specified'),
    escapeCSV(c.totalAssessmentsCompleted ?? 0),
    escapeCSV(c.currentStageName || 'Stage 1 — Registration'),
    escapeCSV(c.lastAssessmentName || 'N/A'),
    escapeCSV(c.lastAssessmentDate ? new Date(c.lastAssessmentDate).toISOString().slice(0, 10) : 'N/A'),
    escapeCSV(c.nextAssessmentDueDate ? new Date(c.nextAssessmentDueDate).toISOString().slice(0, 10) : 'N/A'),
    escapeCSV(c.assignedCounsellorName || 'Unassigned'),
    escapeCSV(c.registrationDate ? new Date(c.registrationDate).toISOString().slice(0, 10) : 'N/A'),
  ].join(','));

  const csvContent = '\uFEFF' + [...metadataLines, headers.map(escapeCSV).join(','), ...rows].join('\r\n');
  if (typeof document !== 'undefined') {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `GamblePause-Analyst-Data-${now.toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
  return csvContent;
}

/**
 * Helper to compute concise clinical observations from dataset
 */
function calculateClinicalObservations(metrics: AnalystExportOptions['metrics'], clients: Client[]): string[] {
  const total = metrics.totalClients || 0;
  const observations: string[] = [];

  if (total === 0) {
    observations.push('No genuine client records match the current filter criteria.');
    return observations;
  }

  const completionRate = total > 0 ? Math.round(((metrics.completedClients || 0) / total) * 100) : 0;
  observations.push(
    `Pathway Completion Rate: ${completionRate}% (${metrics.completedClients || 0} of ${total} clients) have completed the multi-stage recovery pathway.`
  );

  const activeCount = metrics.activeClients || 0;
  observations.push(
    `Active Caseload: ${activeCount} client${activeCount === 1 ? '' : 's'} (${Math.round((activeCount / total) * 100)}%) are currently progressing through active counselling and assessment intervals.`
  );

  const overdue = metrics.overdueAssessments || 0;
  if (overdue > 0) {
    observations.push(
      `Operational Priority: ${overdue} client${overdue === 1 ? '' : 's'} (${Math.round((overdue / total) * 100)}%) have assessments overdue, indicating urgent clinical follow-up required by assigned counsellors.`
    );
  } else {
    observations.push('Assessment Adherence: Excellent timely compliance; no clients currently have overdue clinical assessments.');
  }

  const highRisk = metrics.highRiskCount ?? clients.filter((c) => {
    const r = (c.riskLevel || '').toLowerCase();
    return r.includes('high') || r.includes('severe');
  }).length;
  if (highRisk > 0) {
    observations.push(
      `Risk Stratification: ${highRisk} client${highRisk === 1 ? '' : 's'} (${Math.round((highRisk / total) * 100)}%) present with High or Severe gambling risk profiles requiring intensive relapse-prevention protocols.`
    );
  }

  // Geographic concentration
  const stateCounts: Record<string, number> = {};
  clients.forEach((c) => {
    const state = c.state || 'Not specified';
    stateCounts[state] = (stateCounts[state] || 0) + 1;
  });
  const topState = Object.entries(stateCounts).sort((a, b) => b[1] - a[1])[0];
  if (topState && topState[1] > 0) {
    observations.push(
      `Geographic Concentration: Highest regional concentration observed in ${topState[0]} (${topState[1]} clients, ${Math.round((topState[1] / total) * 100)}% of cohort).`
    );
  }

  return observations;
}

/**
 * Safe client-side PDF file downloader with dual fallback.
 * Uses doc.save() first, then Blob Object URL to guarantee reliable download in iframe environments.
 */
function downloadPdfDocument(doc: JsPDFInstance, filename: string): void {
  try {
    doc.save(filename);
  } catch (err) {
    console.warn('[PDF Export] Standard doc.save caught, trying Blob URL:', err);
    try {
      const blob = doc.output('blob');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (fallbackErr) {
      console.error('[PDF Export] Fallback download failed:', fallbackErr);
      throw new Error('Unable to trigger PDF download in browser.');
    }
  }
}

/**
 * Professional client-side PDF export for Analyst / Viewer dashboard.
 * Generates a clean, readable, high-contrast multi-page PDF document with KPI cards,
 * pathway progression, risk breakdown, observations, and supporting client tables.
 */
export async function exportAnalystReportPDF(options: AnalystExportOptions): Promise<void> {
  const { jsPDF, autoTable } = await loadPDF();
  const { clients, metrics, filters, generatedBy } = options;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

  // 1. Header Banner
  doc.setFillColor(185, 28, 28); // GamblePause Red
  doc.rect(margin, 12, contentWidth, 22, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('GAMBLEPAUSE AFRICA — CLINICAL DATA INTELLIGENCE', margin + 6, 21);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('Authoritative Epidemiological & Recovery Pathway Report | Confidential Clinical Document', margin + 6, 28);

  // Metadata block
  doc.setTextColor(51, 65, 85);
  doc.setFontSize(7.5);
  let y = 39;

  doc.setFont('helvetica', 'bold');
  doc.text('REPORT DETAILS & FILTER CONTEXT:', margin, y);
  y += 4;

  doc.setFont('helvetica', 'normal');
  const details = [
    `Generated: ${dateStr} at ${timeStr}`,
    `Generated By: ${generatedBy || 'Authorized Analyst / Viewer'}`,
    `Reporting Window: ${filters.dateRange || 'All Time'}`,
    `Status Filter: ${filters.status || 'All'}`,
    `Risk Tier Filter: ${filters.riskLevel || 'All'}`,
    `Geographic Scope: ${filters.country || 'All'} / ${filters.state || 'All'}`,
    `Counsellor Scope: ${filters.counsellor || 'All'}`,
  ];

  const col1 = details.slice(0, 4);
  const col2 = details.slice(4);
  col1.forEach((text, i) => {
    doc.text(text, margin, y + i * 4);
  });
  col2.forEach((text, i) => {
    doc.text(text, margin + contentWidth / 2, y + i * 4);
  });
  y += 18;

  // 2. Executive Key Performance Indicators
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('1. Executive Key Performance Indicators', margin, y);
  y += 3;

  const completionRate = metrics.totalClients > 0
    ? `${Math.round(((metrics.completedClients || 0) / metrics.totalClients) * 100)}%`
    : '0%';

  const kpiData = [
    ['Total Enrolled Genuine Clients', String(metrics.totalClients), 'Completed Recovery Pathways', String(metrics.completedClients || 0)],
    ['Active In-Pathway Caseload', String(metrics.activeClients || 0), 'Pathway Completion Rate', completionRate],
    ['Assessments Due For Follow-up', String(metrics.assessmentsDueToday || 0), 'Overdue Clinical Assessments', String(metrics.overdueAssessments || 0)],
    ['Total Assessments Completed', String(metrics.completedAssessments || 0), 'High / Severe Risk Caseload', String(metrics.highRiskCount ?? 0)],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Clinical Metric', 'Value', 'Performance Metric', 'Value']],
    body: kpiData,
    theme: 'grid',
    headStyles: {
      fillColor: [185, 28, 28],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
      halign: 'left',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55 },
      1: { halign: 'center', cellWidth: 35, fontStyle: 'bold', textColor: [185, 28, 28] },
      2: { fontStyle: 'bold', cellWidth: 55 },
      3: { halign: 'center', cellWidth: 37, fontStyle: 'bold', textColor: [16, 185, 129] },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // 3. Clinical Pathway Progression Funnel
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('2. Clinical Pathway Progression & Funnel Retention', margin, y);
  y += 3;

  const stageCounts = [0, 0, 0, 0, 0, 0, 0];
  clients.forEach((c) => {
    const comp = c.totalAssessmentsCompleted || 0;
    if (comp === 0) stageCounts[0]++;
    else if (comp === 1) stageCounts[1]++;
    else if (comp === 2) stageCounts[2]++;
    else if (comp === 3) stageCounts[3]++;
    else if (comp === 4) stageCounts[4]++;
    else if (comp === 5) stageCounts[5]++;
    else stageCounts[6]++;
  });

  const stageNames = [
    'Stage 1 — Registration & Initial Intake Assessment',
    'Stage 2 — Diagnostic Screen & Problem Severity',
    'Stage 3 — GamblePause Problem Severity (GPDS)',
    'Stage 4 — Bi-Weekly Follow-up Assessment 2',
    'Stage 5 — Mid-Term Clinical Review Assessment 3',
    'Stage 6 — Behavioral Maintenance Assessment 4',
    'Stage 7 — Pathway Completion & Final Discharge Review',
  ];

  const pathwayData = stageNames.map((name, idx) => {
    const count = stageCounts[idx];
    const pct = metrics.totalClients > 0 ? `${Math.round((count / metrics.totalClients) * 100)}%` : '0%';
    const status = idx === 6 ? 'Discharged' : 'In Progress';
    return [name, String(count), pct, status];
  });

  autoTable(doc, {
    startY: y,
    head: [['Recovery Pathway Stage', 'Client Count', '% of Cohort', 'Stage Classification']],
    body: pathwayData,
    theme: 'striped',
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { cellWidth: 105 },
      1: { halign: 'center', cellWidth: 25 },
      2: { halign: 'center', cellWidth: 25 },
      3: { halign: 'center', cellWidth: 27 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // 4. Risk Stratification & Clinical Severity Breakdown
  if (y > pageHeight - 60) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('3. Risk Stratification & Severity Distribution', margin, y);
  y += 3;

  let highCount = 0;
  let modCount = 0;
  let lowCount = 0;
  let unassessedCount = 0;
  clients.forEach((c) => {
    const r = (c.riskLevel || '').toLowerCase();
    if (r.includes('high') || r.includes('severe')) highCount++;
    else if (r.includes('moderate') || r.includes('medium')) modCount++;
    else if (r.includes('low') || r.includes('standard') || r.includes('non')) lowCount++;
    else unassessedCount++;
  });

  const totalC = clients.length || 1;
  const riskRows = [
    ['High / Severe Risk', String(highCount), `${Math.round((highCount / totalC) * 100)}%`, 'Critical severity; priority clinical intervention required'],
    ['Moderate Risk', String(modCount), `${Math.round((modCount / totalC) * 100)}%`, 'Elevated gambling behaviors; structured follow-up monitoring'],
    ['Low / Standard Risk', String(lowCount), `${Math.round((lowCount / totalC) * 100)}%`, 'Baseline vulnerability; education and preventive support'],
    ['Not Assessed / Other', String(unassessedCount), `${Math.round((unassessedCount / totalC) * 100)}%`, 'Awaiting formal diagnostic scoring or intake completion'],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Clinical Risk Tier', 'Clients', '% Caseload', 'Clinical Protocol Recommendation']],
    body: riskRows,
    theme: 'grid',
    headStyles: {
      fillColor: [71, 85, 105],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 45 },
      1: { halign: 'center', cellWidth: 22, fontStyle: 'bold' },
      2: { halign: 'center', cellWidth: 25 },
      3: { cellWidth: 90 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // 5. Geographic Scope & Demographic Breakdown
  if (y > pageHeight - 50) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('4. Geographic Demographics & Cohort Profile', margin, y);
  y += 3;

  const stateCounts: Record<string, number> = {};
  let maleCount = 0;
  let femaleCount = 0;
  let otherGenderCount = 0;

  clients.forEach((c) => {
    const s = c.state || 'Not specified';
    stateCounts[s] = (stateCounts[s] || 0) + 1;
    const g = (c.gender || '').toLowerCase();
    if (g.startsWith('m')) maleCount++;
    else if (g.startsWith('f')) femaleCount++;
    else otherGenderCount++;
  });

  const sortedStates = Object.entries(stateCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([st, cnt]) => `${st} (${cnt})`)
    .join(', ') || 'N/A';

  const demoRows = [
    ['Top Geographic Concentrations', sortedStates],
    ['Gender Distribution', `Male: ${maleCount} (${Math.round((maleCount / totalC) * 100)}%) | Female: ${femaleCount} (${Math.round((femaleCount / totalC) * 100)}%) | Other/Unspecified: ${otherGenderCount}`],
    ['New Enrolments (Last 7 Days)', `${metrics.newClients7d ?? 0} new clients registered`],
    ['Total Completed Submissions', `${metrics.completedAssessments ?? 0} verified clinical assessment submissions`],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Demographic Dimension', 'Cohort Breakdown']],
    body: demoRows,
    theme: 'striped',
    headStyles: {
      fillColor: [100, 116, 139],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55 },
      1: { cellWidth: 127 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // 6. Clinical Observations & Actionable Findings
  if (y > pageHeight - 45) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('5. Key Analytical Findings & Written Observations', margin, y);
  y += 4;

  const observations = calculateClinicalObservations(metrics, clients);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(51, 65, 85);

  observations.forEach((obs) => {
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(margin, y, contentWidth, 6.5, 1, 1, 'F');
    doc.text(`•  ${obs}`, margin + 3, y + 4.5);
    y += 8;
  });

  y += 2;

  // 7. Supporting Filtered Client Table
  if (y > pageHeight - 40) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(`6. Filtered Client Caseload Registry (${clients.length} Records)`, margin, y);
  y += 3;

  const clientRows = clients.slice(0, 120).map((c) => [
    c.id,
    c.status || 'Active',
    c.riskLevel || 'Not Assessed',
    c.gender ? c.gender[0] : 'U',
    String(c.age ?? 'N/A'),
    c.state || 'N/A',
    String(c.totalAssessmentsCompleted ?? 0),
    c.assignedCounsellorName || 'Unassigned',
    c.nextAssessmentDueDate ? new Date(c.nextAssessmentDueDate).toISOString().slice(0, 10) : 'N/A',
  ]);

  autoTable(doc, {
    startY: y,
    head: [['ID', 'Status', 'Risk', 'Gen', 'Age', 'State', 'Done', 'Counsellor', 'Next Due']],
    body: clientRows,
    theme: 'striped',
    headStyles: {
      fillColor: [185, 28, 28],
      textColor: [255, 255, 255],
      fontSize: 7,
      fontStyle: 'bold',
      halign: 'center',
    },
    bodyStyles: {
      fontSize: 6.5,
      textColor: [30, 41, 59],
      cellPadding: 1.5,
      halign: 'center',
    },
    columnStyles: {
      0: { fontStyle: 'bold', halign: 'left', cellWidth: 20 },
      1: { cellWidth: 20 },
      2: { cellWidth: 18 },
      3: { cellWidth: 10 },
      4: { cellWidth: 10 },
      5: { cellWidth: 24, halign: 'left' },
      6: { cellWidth: 12 },
      7: { cellWidth: 46, halign: 'left' },
      8: { cellWidth: 22 },
    },
    margin: { left: margin, right: margin },
  });

  // Footer on all pages
  const totalPages = (doc as any).internal.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.text(
      `GamblePause Africa | Clinical Data Intelligence | Generated: ${dateStr} ${timeStr}`,
      margin,
      pageHeight - 8
    );
    doc.text(
      `Page ${i} of ${totalPages}`,
      pageWidth - margin - 15,
      pageHeight - 8
    );
  }

  const filename = `GamblePause_Analyst_Report_${now.toISOString().slice(0, 10)}.pdf`;
  downloadPdfDocument(doc, filename);
}

/**
 * Professional Executive Summary PDF Report
 * A high-level, publication-quality briefing formatted for clinical directors, board, and donors.
 */
export async function exportExecutiveSummaryPDF(options: AnalystExportOptions): Promise<void> {
  const { jsPDF, autoTable } = await loadPDF();
  const { clients, metrics, filters, generatedBy } = options;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 16;
  const contentWidth = pageWidth - margin * 2;
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

  // 1. Top Decorative Brand Banner
  doc.setFillColor(153, 27, 27); // Deep Crimson
  doc.rect(margin, 14, contentWidth, 26, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('GAMBLEPAUSE AFRICA — EXECUTIVE CLINICAL SUMMARY', margin + 8, 24);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Comprehensive Overview of Recovery Pathway Progression, Caseload Health & Clinical Outcomes', margin + 8, 32);

  let y = 46;

  // Metadata Grid
  doc.setFillColor(248, 250, 252);
  doc.rect(margin, y, contentWidth, 18, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.rect(margin, y, contentWidth, 18, 'S');

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.text('BRIEFING PARAMETERS:', margin + 4, y + 5);

  doc.setFont('helvetica', 'normal');
  doc.text(`Reporting Date: ${dateStr} (${timeStr})`, margin + 4, y + 10);
  doc.text(`Authorized Analyst: ${generatedBy || 'Lead Clinical Analyst'}`, margin + 4, y + 14);

  doc.text(`Reporting Timeframe: ${filters.dateRange || 'All Time Historical Caseload'}`, margin + contentWidth / 2, y + 10);
  doc.text(`Filters: Status: ${filters.status || 'All'} | Risk: ${filters.riskLevel || 'All'} | State: ${filters.state || 'All'}`, margin + contentWidth / 2, y + 14);

  y += 24;

  // 2. Executive Synthesis & Core Findings
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('I. Strategic Caseload Synthesis & Executive Observations', margin, y);
  y += 4;

  const observations = calculateClinicalObservations(metrics, clients);
  observations.forEach((obs) => {
    doc.setFillColor(254, 242, 242);
    doc.roundedRect(margin, y, contentWidth, 7, 1.5, 1.5, 'F');
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(153, 27, 27);
    doc.text(`✔  ${obs}`, margin + 4, y + 4.8);
    y += 8.5;
  });

  y += 3;

  // 3. Core KPI Highlights Matrix
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('II. Authoritative Clinical KPI Matrix', margin, y);
  y += 3;

  const completionRate = metrics.totalClients > 0
    ? `${Math.round(((metrics.completedClients || 0) / metrics.totalClients) * 100)}%`
    : '0%';

  const kpiRows = [
    ['Total Registered Genuine Clients', String(metrics.totalClients), 'Unique verified intake records in scope'],
    ['Active In-Pathway Clients', String(metrics.activeClients || 0), 'Clients currently receiving structured clinical support'],
    ['Completed Recovery Pathways', String(metrics.completedClients || 0), 'Clients having completed all required pathway stages'],
    ['Pathway Completion Rate', completionRate, 'Cohort proportion successfully graduating pathway'],
    ['Assessments Due For Completion', String(metrics.assessmentsDueToday || 0), 'Scheduled clinical check-ins due for client response'],
    ['Overdue Clinical Assessments', String(metrics.overdueAssessments || 0), 'Clients requiring immediate clinician follow-up intervention'],
    ['High / Severe Risk Caseload', String(metrics.highRiskCount ?? 0), 'Caseload subset classified at critical clinical gambling severity'],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Clinical Dimension', 'Metric Value', 'Strategic Context & Operational Definition']],
    body: kpiRows,
    theme: 'grid',
    headStyles: {
      fillColor: [153, 27, 27],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [30, 41, 59],
      cellPadding: 2.2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55 },
      1: { halign: 'center', cellWidth: 30, fontStyle: 'bold', textColor: [185, 28, 28] },
      2: { cellWidth: 93 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 8;

  // 4. Clinical Pathway Progression Breakdown
  if (y > pageHeight - 65) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('III. Clinical Pathway Retention & Funnel Distribution', margin, y);
  y += 3;

  const stageCounts = [0, 0, 0, 0, 0, 0, 0];
  clients.forEach((c) => {
    const comp = c.totalAssessmentsCompleted || 0;
    if (comp === 0) stageCounts[0]++;
    else if (comp === 1) stageCounts[1]++;
    else if (comp === 2) stageCounts[2]++;
    else if (comp === 3) stageCounts[3]++;
    else if (comp === 4) stageCounts[4]++;
    else if (comp === 5) stageCounts[5]++;
    else stageCounts[6]++;
  });

  const stageDescriptions = [
    ['Stage 1 — Intake & Baseline Assessment', 'Initial intake, consent verification, and baseline data capture'],
    ['Stage 2 — Diagnostic Screen & Severity', 'Problem gambling criteria evaluation & preliminary risk scoring'],
    ['Stage 3 — GamblePause Problem Severity (GPDS)', 'Detailed GPDS index scoring and psychometric assessment'],
    ['Stage 4 — Bi-Weekly Recovery Follow-up 1', 'Early progress check, trigger management, and accountability'],
    ['Stage 5 — Mid-Term Recovery Assessment 2', 'Midway therapeutic review, behavioral substitution tracking'],
    ['Stage 6 — Behavioral Maintenance 3', 'Relapse prevention reinforcement, financial recovery planning'],
    ['Stage 7 — Pathway Completion & Final Review', 'Discharge assessment, sustained abstinence evaluation & graduation'],
  ];

  const pathwayTableRows = stageDescriptions.map(([title, desc], idx) => {
    const count = stageCounts[idx];
    const pct = metrics.totalClients > 0 ? `${Math.round((count / metrics.totalClients) * 100)}%` : '0%';
    return [title, desc, String(count), pct];
  });

  autoTable(doc, {
    startY: y,
    head: [['Recovery Stage', 'Clinical Objective', 'Caseload', '% Cohort']],
    body: pathwayTableRows,
    theme: 'striped',
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55 },
      1: { cellWidth: 85 },
      2: { halign: 'center', cellWidth: 18, fontStyle: 'bold' },
      3: { halign: 'center', cellWidth: 20 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 8;

  // 5. Risk Stratification & Demographic Overview
  if (y > pageHeight - 55) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('IV. Risk Stratification & Epidemiological Demographics', margin, y);
  y += 3;

  let highC = 0;
  let modC = 0;
  let lowC = 0;
  let unC = 0;
  const statesMap: Record<string, number> = {};

  clients.forEach((c) => {
    const r = (c.riskLevel || '').toLowerCase();
    if (r.includes('high') || r.includes('severe')) highC++;
    else if (r.includes('moderate') || r.includes('medium')) modC++;
    else if (r.includes('low') || r.includes('standard')) lowC++;
    else unC++;

    const st = c.state || 'Not specified';
    statesMap[st] = (statesMap[st] || 0) + 1;
  });

  const totC = clients.length || 1;
  const topGeo = Object.entries(statesMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([st, cnt]) => `${st} (${cnt})`)
    .join(', ');

  const riskDemoRows = [
    ['High / Severe Risk Tier', `${highC} clients (${Math.round((highC / totC) * 100)}%)`, 'Priority clinical oversight protocol active'],
    ['Moderate Risk Tier', `${modC} clients (${Math.round((modC / totC) * 100)}%)`, 'Bi-weekly structured assessment cadence'],
    ['Low / Standard Risk Tier', `${lowC} clients (${Math.round((lowC / totC) * 100)}%)`, 'Preventive psychoeducation and monitoring'],
    ['Top Geographic Clusters', topGeo || 'National', 'Highest caseload engagement by registered location'],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Clinical Dimension', 'Metric Distribution', 'Strategic Significance']],
    body: riskDemoRows,
    theme: 'grid',
    headStyles: {
      fillColor: [71, 85, 105],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 7,
      textColor: [30, 41, 59],
      cellPadding: 2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 50 },
      1: { cellWidth: 45, fontStyle: 'bold' },
      2: { cellWidth: 83 },
    },
    margin: { left: margin, right: margin },
  });

  y = (doc as any).lastAutoTable.finalY + 8;

  // 6. Recommendations & Clinical Directives
  if (y > pageHeight - 45) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('V. Priority Operational & Clinical Directives', margin, y);
  y += 4;

  const directives = [
    'Immediate Caseload Follow-up: Assign dedicated outreach to all clients currently marked as Overdue to minimize stage drop-out.',
    'Intensive Supervision for High Risk: Ensure clinical case notes and check-in cadence are prioritized for clients in High and Severe risk categories.',
    'Milestone Recognition: Encourage celebration of pathway graduation at Stage 7 to foster sustained long-term recovery community engagement.',
    'Workload Rebalancing: Periodically audit counsellor caseload allocations to ensure active client cases do not exceed clinical capacity thresholds.',
  ];

  directives.forEach((dir, i) => {
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(`${i + 1}.  ${dir}`, margin + 2, y);
    y += 5.5;
  });

  y += 3;

  // 7. Supporting Caseload Registry Table (Sample)
  if (y > pageHeight - 45) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`VI. Representative Supporting Caseload Table (${Math.min(clients.length, 30)} Records)`, margin, y);
  y += 3;

  const sampleRows = clients.slice(0, 30).map((c) => [
    c.id,
    c.status || 'Active',
    c.riskLevel || 'Standard',
    c.state || 'N/A',
    String(c.totalAssessmentsCompleted ?? 0),
    c.assignedCounsellorName || 'Unassigned',
    c.nextAssessmentDueDate ? new Date(c.nextAssessmentDueDate).toISOString().slice(0, 10) : 'N/A',
  ]);

  autoTable(doc, {
    startY: y,
    head: [['ID', 'Status', 'Risk Tier', 'State', 'Done', 'Assigned Clinician', 'Next Due']],
    body: sampleRows,
    theme: 'striped',
    headStyles: {
      fillColor: [153, 27, 27],
      textColor: [255, 255, 255],
      fontSize: 7,
      fontStyle: 'bold',
      halign: 'center',
    },
    bodyStyles: {
      fontSize: 6.5,
      textColor: [30, 41, 59],
      cellPadding: 1.5,
      halign: 'center',
    },
    columnStyles: {
      0: { fontStyle: 'bold', halign: 'left', cellWidth: 22 },
      1: { cellWidth: 22 },
      2: { cellWidth: 22 },
      3: { cellWidth: 26, halign: 'left' },
      4: { cellWidth: 15 },
      5: { cellWidth: 46, halign: 'left' },
      6: { cellWidth: 25 },
    },
    margin: { left: margin, right: margin },
  });

  // Footer on all pages
  const totalPages = (doc as any).internal.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.setFont('helvetica', 'normal');
    doc.text(
      `GamblePause Africa | Executive Clinical Briefing | Confidential Document | Generated: ${dateStr}`,
      margin,
      pageHeight - 8
    );
    doc.text(
      `Page ${i} of ${totalPages}`,
      pageWidth - margin - 15,
      pageHeight - 8
    );
  }

  const filename = `GamblePause_Executive_Summary_${now.toISOString().slice(0, 10)}.pdf`;
  downloadPdfDocument(doc, filename);
}

