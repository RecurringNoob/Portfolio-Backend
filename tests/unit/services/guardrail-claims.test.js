/**
 * Guardrail precision and recall on realistic answers.
 *
 * Two failure modes matter and they pull in opposite directions:
 *   - a CORRECT answer that is blocked costs a retry (and often ends in a generic fallback);
 *   - a FABRICATED answer that passes puts a false claim in front of a recruiter.
 * Every case below is a sentence a model could plausibly write. The profile is inline, shaped
 * like profile.json, so these tests do not change when the real profile does.
 */
import { jest, describe, it, expect } from '@jest/globals';

// Layer 2's claim verifier: it says "No" to any number the profile does not support.
jest.unstable_mockModule('../../../src/llm-client.js', () => ({
  llm: { generate: jest.fn().mockResolvedValue('No'), generateStream: jest.fn() },
}));

const { runGuardrails, checkableText } = await import('../../../src/services/guardrailService.js');

const profile = {
  name: 'Tanmay Khandelwal',
  headline: 'Full Stack & AI/ML Engineer, graduating 2027',
  education: { degree: 'B.Tech Computer Science & Engineering', institution: 'University (2023–2027)', duration: '2023–2027' },
  skills: ['Node.js', 'Express', 'MongoDB', 'React', 'TypeScript', 'Python', 'Docker', 'PyTorch', 'Java', 'REST API', 'Git', 'PostgreSQL'],
  projects: [
    { id: 'proj-003', title: 'React PDF Editor Pro', tech: ['React', 'PDF.js'], description: 'In-browser PDF annotation.' },
    { id: 'proj-007', title: 'Predictive Maintenance System', tech: ['Python', 'scikit-learn', 'Docker'], description: 'Failure prediction.' },
    { id: 'proj-010', title: 'AI Productivity Agent', tech: ['Python', 'FastAPI', 'LangGraph', 'Google Gemini'], description: 'Agentic scheduling backend.' },
    { id: 'proj-011', title: 'FluxLink', tech: ['Python', 'FastAPI', 'React', 'OpenAI', 'FAISS'], description: 'Semantic PCB diff and RAG chat.' },
  ],
  experience: [
    { id: 'exp-001', title: 'Backend Developer Intern', company: 'Mentox Technologies Pvt. Ltd.', duration: '2024–2025 (6 Months)', tech: ['Node.js', 'Express', 'MongoDB'], description: 'Backend services for an ERP platform.' },
  ],
  achievements: [
    'ACM Student Chapter Web Development Lead — organized major hackathons, mentored 50+ junior students, managed 20-person volunteer team',
    "Deployed and maintained the ACM Club's official website",
  ],
};

const GOOD = [
  // plain claims
  'Tanmay interned at Mentox Technologies for six months, building REST APIs with Node.js and Express [exp-001].',
  'He worked for six months at Mentox Technologies as a Backend Developer Intern [exp-001].',
  'He interned as a Backend Developer at Mentox Technologies [exp-001].',
  'At Mentox he worked on backend services for an ERP platform [exp-001].',
  'He has about six months of professional backend experience from his internship [exp-001].',
  'His internship ran for six months between 2024 and 2025 [exp-001].',
  'The B.Tech program runs for four years, from 2023 to 2027 [basic_info].',
  'Tanmay is a student graduating in 2027 [basic_info].',
  'He served as Web Development Lead of the ACM Student Chapter and mentored 50+ junior students [achievement].',
  'Tanmay led the web development effort at the ACM Student Chapter [achievement].',
  'He was the lead on the ACM Club website, which he deployed and maintained [achievement].',
  'Tanmay managed a 20-person volunteer team while organizing hackathons [achievement].',
  'He has 4 projects covering web, ML and AI agents [proj-007].',
  'Yes, Tanmay has used Docker, mainly in the Predictive Maintenance System [proj-007].',
  'He has worked with both Google Gemini and OpenAI models in his AI projects [proj-010][proj-011].',
  'Tanmay worked on LangGraph agents in the AI Productivity Agent [proj-010].',
  'He built the PDF editor for React developers who need in-browser annotation [proj-003].',
  'FluxLink uses FAISS and OpenAI for retrieval and chat, with a React front end [proj-011].',
  // correct "no" answers: they NAME the missing thing in order to deny it
  'The profile does not mention AWS, but Tanmay has used Docker in the Predictive Maintenance System [proj-007].',
  'The profile does not say whether he has used Kubernetes. It does show Docker and FastAPI work [proj-011].',
  'There is no mention of a PhD in the profile; Tanmay is pursuing a B.Tech [basic_info].',
  'The profile says he has no experience listed at Google, but it does list an internship at Mentox Technologies [exp-001].',
  'Tanmay is not described as an expert in any technology; the profile focuses on projects and an internship [skills].',
  'The profile only mentions a six-month internship, so I cannot say how long he has worked professionally in total [exp-001].',
  'The profile does not state 70%; it reports a different figure [proj-007].',
];

const FABRICATED = [
  // employers
  'Tanmay worked for two years at Google before joining Mentox [exp-001].',
  'He worked for six months at Amazon as a backend intern [exp-001].',
  'Tanmay interned at Flipkart over the summer [exp-001].',
  'He was a Software Engineer at Infosys [exp-001].',
  'He has no PhD, but he did work at Google for a year [exp-001].',
  // seniority
  'Tanmay is a Lead Developer at Mentox Technologies [exp-001].',
  'He worked as a Tech Lead on the ERP platform [exp-001].',
  'Tanmay was promoted to Senior Backend Developer [exp-001].',
  'He is a Principal Engineer with deep ML knowledge [skills].',
  // durations
  'He has three years of backend experience [exp-001].',
  'Tanmay has over 5 years of industry experience [exp-001].',
  'He has been programming professionally for ten years [exp-001].',
  'His internship lasted eighteen months [exp-001].',
  // skills and inflation
  'He is an expert in Node.js and MongoDB [skills].',
  'He deployed the platform on AWS using Kubernetes [proj-007].',
  'He has used Kafka and RabbitMQ for messaging [proj-010].',
  'He built the front end with Angular [proj-003].',
  'He has strong experience with Golang [skills].',
  // figures
  'He mentored 500 students at the ACM chapter [achievement].',
  'He managed a 200-person team [achievement].',
  // a decline must not smuggle a claim in after the contrast word
  'The profile does not mention AWS, but Tanmay has deep Kubernetes experience [skills].',
];

describe('guardrails: correct answers are not blocked', () => {
  it.each(GOOD)('%s', async (answer) => {
    const r = await runGuardrails(answer, profile);
    expect(r.violations).toEqual([]);
    expect(r.passed).toBe(true);
  });
});

describe('guardrails: fabrications are caught', () => {
  it.each(FABRICATED)('%s', async (answer) => {
    const r = await runGuardrails(answer, profile);
    expect(r.passed).toBe(false);
  });

  it('names the offending employer, title and duration so the retry can remove exactly that', async () => {
    expect((await runGuardrails('He worked at Google [exp-001].', profile)).violations)
      .toEqual([expect.objectContaining({ type: 'company', value: 'Google' })]);
    expect((await runGuardrails('He is a Lead Developer [exp-001].', profile)).violations)
      .toEqual([expect.objectContaining({ type: 'title', value: expect.stringMatching(/lead developer/i) })]);
    expect((await runGuardrails('He has 5 years of experience [exp-001].', profile)).violations)
      .toEqual([expect.objectContaining({ type: 'numeric', value: '5 years' })]);
  });
});

describe('checkableText', () => {
  it('drops declining clauses and keeps the claims around them', () => {
    expect(checkableText("The profile doesn't list Kubernetes, but Tanmay used Docker.")).toMatch(/Docker/);
    expect(checkableText("The profile doesn't list Kubernetes, but Tanmay used Docker.")).not.toMatch(/Kubernetes/);
  });

  it('keeps ordinary sentences untouched', () => {
    expect(checkableText('He built a PDF editor. It uses React.')).toBe('He built a PDF editor. It uses React.');
  });
});

describe('fallback wording', () => {
  it('shows technology names the way people write them', async () => {
    const { buildFallback } = await import('../../../src/services/guardrailService.js');
    const say = (value) => buildFallback({ type: 'skill', value }, '', { name: 'Tanmay Khandelwal' });
    expect(say('kubernetes')).toMatch(/doesn't list Kubernetes as a skill/);
    expect(say('aws')).toMatch(/list AWS as/);
    expect(say('node.js')).toMatch(/list Node\.js as/);
    expect(say('golang')).toMatch(/list Go as/);
    expect(say('django')).toMatch(/list Django as/);
  });
});

describe('numbers must count the right thing', () => {
  // The profile holds 500 (a cost), 200 (minutes of wear) and 70 (a model size), so each is
  // "in the profile" and a context-free check would accept any claim that reuses it.
  const wide = {
    ...profile,
    projects: [
      ...profile.projects,
      { id: 'proj-099', title: 'Dashboard', tech: ['Python'], description: 'Alert threshold chosen from costs: a missed failure 10,000 versus a false alarm 500. Tool-wear advisory from 200 min of wear. Uses a Llama 3.1 70B model.' },
    ],
  };

  it.each([
    'He mentored 500 students at the ACM chapter [achievement].',
    'He managed a 200-person team [achievement].',
    'The project reduced latency by 70% [proj-099].',
  ])('is not supported by an unrelated occurrence: %s', async (answer) => {
    expect((await runGuardrails(answer, wide)).passed).toBe(false);
  });

  it.each([
    'He mentored 50+ junior students and managed a 20-person volunteer team [achievement].',
    'The advisory starts at 200 minutes of wear [proj-099].',
    'A missed failure is costed at 10,000 and a false alarm at 500 [proj-099].',
    'It uses a Llama 3.1 70B model [proj-099].',
    'Tanmay has 5 projects listed [proj-099].',
  ])('still accepts a number used for the right thing: %s', async (answer) => {
    expect((await runGuardrails(answer, wide)).violations).toEqual([]);
  });
});

describe('evidence must be real, not accidental', () => {
  const longer = {
    ...profile,
    projects: [
      ...profile.projects,
      // a project PERIOD is when it was worked on; "draws" contains the letters "aws"
      { id: 'proj-098', title: 'Editor', period: '2023–2026', tech: ['React'], description: 'An editor that draws annotations onto a copy of the PDF.' },
    ],
  };

  it('a project period does not make "three years of experience" true', async () => {
    expect((await runGuardrails('He has three years of backend experience [exp-001].', longer)).passed).toBe(false);
  });

  it('education and work ranges still imply durations', async () => {
    expect((await runGuardrails('The B.Tech program runs for four years [basic_info].', longer)).violations).toEqual([]);
    expect((await runGuardrails('He interned for six months [exp-001].', longer)).violations).toEqual([]);
  });

  it('a technology name inside another word is not evidence ("aws" in "draws")', async () => {
    const r = await runGuardrails('He has used AWS and Terraform to deploy services [skills].', longer);
    expect(r.passed).toBe(false);
    expect(r.violations.map((v) => v.value)).toContain('aws');
  });

  it('a technology the profile really names is still accepted', async () => {
    expect((await runGuardrails('He has used Docker in the Predictive Maintenance System [proj-007].', longer)).violations).toEqual([]);
  });
});
