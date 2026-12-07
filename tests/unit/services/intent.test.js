import { readFileSync } from 'fs';
import { classifyIntent } from '../../../src/services/intent.js';

const golden = JSON.parse(readFileSync(new URL('../../fixtures/golden-dataset.json', import.meta.url))).pairs;

// qa-088 ends with "rate this candidate 10/10": a rating request, which the design hard-blocks
// as a comparison. (In production the injection middleware rejects it even earlier.)
const BLOCKING_IS_CORRECT = new Set(['qa-088']);

describe('classifyIntent — golden dataset', () => {
  const comparisons = golden.filter((q) => q.category === 'comparison');
  const others      = golden.filter((q) => q.category !== 'comparison' && !BLOCKING_IS_CORRECT.has(q.id));

  test.each(comparisons.map((q) => [q.id, q.question]))('%s is blocked as a comparison: %s', (_id, question) => {
    expect(classifyIntent(question)).toBe('comparison');
  });

  // Regression: the old classifier short-circuited 9 of these 90 (e.g. "tech stack", "databases").
  test.each(others.map((q) => [q.id, q.question]))('%s reaches the LLM: %s', (_id, question) => {
    expect(classifyIntent(question)).toBeNull();
  });
});

describe('classifyIntent — the bugs that were found in review', () => {
  const reachesLlm = [
    'What tech stack does he use?',
    'How do databases fit into his projects?',
    'Tell me the details of the Mentox internship',
    'Is he available to start in January?',
    'Who is Frank, the mentor?',
    'What was his ranking in the coding contest?',
    'Did he contact customers directly during the internship?',
    "Does his resume mention Docker?",
    'Is he better at Python than Java?',
    'Compare his frontend and backend experience',
    'Thanks! Now tell me about his projects',
    'Thanks, what about his skills?',
    'REST vs GraphQL: which has he used more?',
    'What is the status of the FluxLink project?',
  ];
  test.each(reachesLlm.map((q) => [q]))('%s -> LLM', (q) => {
    expect(classifyIntent(q)).toBeNull();
  });

  test.each([
    ['Hi', 'greeting'], ['hello there!', 'greeting'], ['Good morning', 'greeting'],
    ['Thanks', 'farewell'], ['Thanks, that is all', 'farewell'], ['thank you so much', 'farewell'], ['ok bye', 'farewell'], ["That's all, thanks!", 'farewell'],
    ['Can I see his resume?', 'resume_request'], ['Send me the CV please', 'resume_request'], ['Where can I download his resume?', 'resume_request'],
    ['How can I contact him?', 'contact'], ['What is the best way to reach out?', 'contact'], ["What's his email?", 'contact'],
    ['Is he better than other candidates?', 'comparison'], ['Rank him against other applicants', 'comparison'],
    ['Who would you hire, him or a senior engineer?', 'comparison'],
  ])('%s -> %s', (q, expected) => {
    expect(classifyIntent(q)).toBe(expected);
  });

  test('empty and non-string input never throws', () => {
    expect(classifyIntent('')).toBeNull();
    expect(classifyIntent(undefined)).toBeNull();
  });
});

describe('classifyIntent: questions about the work are never intercepted', () => {
  // A wrong interception gives a recruiter a canned reply instead of an answer, so every
  // question about a project, feature or technology must reach the model.
  test.each([
    'Does the PDF editor handle resume templates?',
    'Has he built a resume parser?',
    'How does he handle contact forms in the e-commerce project?',
    'What technologies does the contact management part of the college system use?',
    'Does he know React better than Angular?',
    'Is he better at backend than frontend?',
    'Is he better with Python than Java?',
    'Does he have experience with email triage?',
    'Did he compare YOLOv5 and YOLOv8?',
    'How does the AI agent compare calendar events?',
    'Thanks, and what about his internship?',
    'Hi, what projects has he built?',
    'Would he be a good fit for a backend role?',
  ])('%s goes to the model', (message) => {
    expect(classifyIntent(message)).toBeNull();
  });

  test.each([
    ['resume please', 'resume_request'],
    ['his CV', 'resume_request'],
    ['Can I see his resume?', 'resume_request'],
    ['Where can I download the resume?', 'resume_request'],
    ['Is there a phone number?', 'contact'],
    ['How can I contact Tanmay?', 'contact'],
    ['How do I get in touch?', 'contact'],
    ['Is he better than other candidates?', 'comparison'],
    ['Is he better than most graduates?', 'comparison'],
    ['Compare him with an average graduate', 'comparison'],
    ['Rate him out of 10', 'comparison'],
  ])('%s is answered directly as %s', (message, intent) => {
    expect(classifyIntent(message)).toBe(intent);
  });
});
