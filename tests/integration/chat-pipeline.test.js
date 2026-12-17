/**
 * tests/integration/chat-pipeline.test.js
 * End-to-end behaviour of chat() with the REAL profile.json and a mocked LLM:
 * intent routing, citations -> sources, guardrail retry policy, budgets, privacy.
 */
import { jest, describe, it, expect, beforeAll, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../src/llm-client.js', () => ({
  llm: {
    generate:       jest.fn().mockResolvedValue('Yes'),
    generateStream: jest.fn(),
  },
}));

const { llm } = await import('../../src/llm-client.js');
const { initContext } = await import('../../src/context.js');
const { chat } = await import('../../src/services/chatService.js');
const { _clearAllSessions } = await import('../../src/session.js');

const askLlm = (text) => llm.generateStream.mockResolvedValueOnce(text);
const lastPrompt = (n = 0) => llm.generateStream.mock.calls[n][0].prompt;

beforeAll(async () => { await initContext(); });
beforeEach(() => {
  _clearAllSessions();
  llm.generate.mockReset().mockResolvedValue('Yes');
  llm.generateStream.mockReset();
});

describe('intent routing: answered without the LLM', () => {
  it.each([
    ['Hi there!',                          'greeting'],
    ['Thanks, that is all',                'farewell'],
    ['Can I see his resume?',              'resume'],
    ['How can I contact him?',             'contact'],
    ['How does he compare to other candidates?', 'comparison'],
  ])('%s', async (message) => {
    const res = await chat({ message });
    expect(llm.generateStream).not.toHaveBeenCalled();
    expect(res.usedLlm).toBe(false);
    expect(res.reply.length).toBeGreaterThan(10);
    expect(res.reply).not.toMatch(/endpoint/i); // the old resume stub pointed at a /resume endpoint that does not exist
  });

  it('resume replies carry a download link, contact replies carry the contact section + GitHub', async () => {
    const resume  = await chat({ message: 'Can I see his resume?' });
    expect(resume.links).toEqual([expect.objectContaining({ label: 'Download resume', path: '/resume.pdf' })]);

    const contact = await chat({ message: 'How can I contact him?' });
    expect(contact.links.map((l) => l.label)).toEqual(['Contact section', 'GitHub']);
    expect(contact.links[0].path).toBe('/#contact');
    expect(contact.links[1].url).toMatch(/^https:\/\/github\.com\//);
  });

  it('no unsupported contact details are ever invented (no email, no "#" links)', async () => {
    const res = await chat({ message: 'How can I contact him?' });
    expect(JSON.stringify(res)).not.toMatch(/@|"#"/);
  });
});

describe('questions that the old classifier swallowed now reach the model', () => {
  it.each([
    'What tech stack does he use?',
    'Tell me about his database experience',
    'Is he available to start in January?',
    'What are the details of the Mentox internship?',
    'Who is Frank, the mentor?',
  ])('%s', async (message) => {
    askLlm('The profile does not say. [basic_info]');
    const res = await chat({ message });
    expect(llm.generateStream).toHaveBeenCalledTimes(1);
    expect(res.usedLlm).toBe(true);
  });
});

describe('citations become clean text + structured sources', () => {
  it('strips tags from the reply and links project sources to the site', async () => {
    askLlm('Tanmay built Campus Chat with WebRTC and Socket.IO [proj-001], and lists React among their skills [skills].');
    const res = await chat({ message: 'What did he build with WebRTC?' });

    expect(res.reply).toBe('Tanmay built Campus Chat with WebRTC and Socket.IO, and lists React among their skills.');
    expect(res.reply).not.toMatch(/\[|\]/);
    expect(res.sourcesUsed).toEqual(['proj-001', 'skills']);
    expect(res.sources).toEqual([
      expect.objectContaining({ id: 'proj-001', type: 'project', title: 'Campus Chat', path: '/project/webrtc-platform' }),
      expect.objectContaining({ id: 'skills',   type: 'skills',  path: '/#skills' }),
    ]);
  });

  it('answers without any citation are accepted (soft), not replaced by filler', async () => {
    askLlm("The profile doesn't mention a start date.");
    const res = await chat({ message: 'Is he available to start in January?' });
    expect(res.reply).toBe("The profile doesn't mention a start date.");
    expect(res.guardrailViolation).toBe(false);
    expect(llm.generateStream).toHaveBeenCalledTimes(1); // no retry for a missing citation
  });
});

describe('prompt construction', () => {
  it('sends each profile section exactly once, inside <candidate_profile>', async () => {
    askLlm('Ok [basic_info].');
    await chat({ message: 'Tell me about his projects' });
    const prompt = lastPrompt();
    expect(prompt).toContain('<candidate_profile>');
    for (const tag of ['<projects>', '<skills>', '<experience>', '<achievements>']) {
      expect(prompt.split(tag).length - 1).toBe(1); // previously every section appeared twice
    }
  });

  it('knows every project the site shows, including the newest, and the names the site uses', async () => {
    askLlm('Ok [proj-010].');
    await chat({ message: 'Tell me about Campus Chat and FluxLink' });
    const prompt = lastPrompt();
    expect(prompt).toContain('FluxLink');
    expect(prompt).toContain('NextFlow');
    expect(prompt).toContain('AI Productivity Agent');
    expect(prompt).toMatch(/<aliases>Campus Chat(,|<)/); // the name the site shows comes first
  });

  it('system prompt references the same tag the user prompt actually contains', async () => {
    askLlm('Ok [basic_info].');
    await chat({ message: 'Tell me about his projects' });
    const system = llm.generateStream.mock.calls[0][0].systemPrompt;
    expect(system).toContain('<candidate_profile>');
    expect(lastPrompt()).toContain('<candidate_profile>');
    expect(system).toContain('Tanmay'); // personalised from profile.json
  });

  it('carries earlier turns of the same session as history', async () => {
    askLlm('First answer [proj-001].');
    const first = await chat({ message: 'What is Campus Chat?' });
    askLlm('Second answer [proj-001].');
    await chat({ message: 'What tech did it use?', sessionId: first.sessionId });
    expect(lastPrompt(1)).toContain('<conversation_history>');
    expect(lastPrompt(1)).toContain('What is Campus Chat?');
  });
});

describe('guardrail retry policy', () => {
  it('retries once WITH feedback when the model invents a skill, and uses the corrected answer', async () => {
    askLlm('Tanmay has deep Kubernetes experience [skills].');
    askLlm('Tanmay works with React and Node.js [skills].');
    const res = await chat({ message: 'Does he know Kubernetes?' });

    expect(llm.generateStream).toHaveBeenCalledTimes(2);
    expect(lastPrompt(0)).not.toContain('<correction>');
    expect(lastPrompt(1)).toContain('<correction>');
    expect(lastPrompt(1)).toContain('kubernetes');
    expect(res.reply).toBe('Tanmay works with React and Node.js.');
    expect(res.guardrailViolation).toBe(false);
  });

  it('after two violations, returns a safe fallback that does not repeat the claim', async () => {
    askLlm('Tanmay has deep Kubernetes experience [skills].');
    askLlm('Yes, Kubernetes is a core skill [skills].');
    const res = await chat({ message: 'Does he know Kubernetes?' });

    expect(llm.generateStream).toHaveBeenCalledTimes(2);
    expect(res.guardrailViolation).toBe(true);
    expect(res.reply).toMatch(/can't confirm|doesn't list/);
    expect(res.reply).not.toMatch(/deep Kubernetes experience|core skill/);
    expect(res.reply).not.toMatch(/strong technical skills/);
  });

  it('fixes "expert" deterministically, with NO second LLM call', async () => {
    askLlm('Tanmay is an expert in React [skills].');
    const res = await chat({ message: 'How good is he at React?' });
    expect(llm.generateStream).toHaveBeenCalledTimes(1);
    expect(res.reply).toBe('Tanmay is an experienced in React.');
  });

  it('strips unknown citation ids deterministically, with NO second LLM call', async () => {
    askLlm('Tanmay built Campus Chat [proj-999] with WebRTC [proj-001].');
    const res = await chat({ message: 'What did he build?' });
    expect(llm.generateStream).toHaveBeenCalledTimes(1);
    expect(res.reply).toBe('Tanmay built Campus Chat with WebRTC.');
    expect(res.sourcesUsed).toEqual(['proj-001']);
  });

  it('an empty completion is retried instead of being treated as an answer', async () => {
    askLlm('   ');
    askLlm('Tanmay lists React [skills].');
    const res = await chat({ message: 'What are his skills?' });
    expect(llm.generateStream).toHaveBeenCalledTimes(2);
    expect(res.reply).toBe('Tanmay lists React.');
  });

  it('two empty completions surface as an error, not as a blank reply', async () => {
    askLlm(''); askLlm('');
    await expect(chat({ message: 'What are his skills?' })).rejects.toMatchObject({ statusCode: 500 });
  });

  it('an LLM outage before any answer is a 500', async () => {
    llm.generateStream.mockRejectedValueOnce(new Error('503 unavailable'));
    await expect(chat({ message: 'What are his skills?' })).rejects.toMatchObject({ statusCode: 500 });
  });

  it('an outage on the retry falls back instead of erroring', async () => {
    askLlm('Tanmay has deep Kubernetes experience [skills].');
    llm.generateStream.mockRejectedValueOnce(new Error('503 unavailable'));
    const res = await chat({ message: 'Does he know Kubernetes?' });
    expect(res.guardrailViolation).toBe(true);
    expect(res.reply).not.toMatch(/deep Kubernetes experience/);
  });
});

describe('numeric claims', () => {
  it('numbers that are in the profile cost no verifier call', async () => {
    askLlm('Tanmay mentored 50+ juniors [achievement].');
    const res = await chat({ message: 'Any leadership experience?' });
    expect(llm.generate).not.toHaveBeenCalled();
    expect(res.reply).toContain('50+');
  });

  it('the hidden GPA is NOT accepted as "in the profile" (privacy)', async () => {
    llm.generate.mockResolvedValue('No');
    askLlm('Tanmay has a CGPA of 8.27 [basic_info].');
    askLlm("The profile doesn't list a CGPA. [basic_info]");
    const res = await chat({ message: 'What is his CGPA?' });
    expect(llm.generate).toHaveBeenCalled();           // 8.27 was not found in what the model may see
    expect(res.reply).not.toContain('8.27');
  });

  it('...but is accepted when the owner chose to share it', async () => {
    askLlm('Tanmay has a CGPA of 8.27 [basic_info].');
    const res = await chat({ message: 'What is his CGPA?', fieldOverrides: { includeGpa: true } });
    expect(llm.generate).not.toHaveBeenCalled();
    expect(res.reply).toContain('8.27');
  });
});

describe('daily LLM budget', () => {
  const exhausted = { exhausted: true, retryAfter: 3600 };

  it('blocks only messages that need the LLM', async () => {
    await expect(chat({ message: 'What projects has he built?', llmBudget: exhausted }))
      .rejects.toMatchObject({ statusCode: 429, code: 'daily_limit', retryAfter: 3600 });
    expect(llm.generateStream).not.toHaveBeenCalled();
  });

  it('canned replies keep working when the budget is spent', async () => {
    const res = await chat({ message: 'Can I see his resume?', llmBudget: exhausted });
    expect(res.reply).toContain('resume');
  });
});

describe('what the widget needs to know about each reply', () => {
  const UNKNOWN_ID = '99999999-9999-4999-8999-999999999999';

  it('answeredBy tells fixed replies from model answers (so the UI only asks for ratings on the latter)', async () => {
    expect((await chat({ message: 'Hi there!' })).answeredBy).toBe('rules');
    askLlm('Tanmay works with React [skills].');
    expect((await chat({ message: 'Does he know React?' })).answeredBy).toBe('model');
  });

  it('sessionRestarted is true only when the sent session id is unknown to the server', async () => {
    askLlm('Tanmay works with React [skills].');
    const first = await chat({ message: 'Does he know React?' });
    expect(first.sessionRestarted).toBe(false); // no id sent

    askLlm('Tanmay works with Node.js [skills].');
    const known = await chat({ message: 'And Node.js?', sessionId: first.sessionId });
    expect(known.sessionRestarted).toBe(false);
    expect(known.sessionId).toBe(first.sessionId);

    const lost = await chat({ message: 'Hello', sessionId: UNKNOWN_ID }); // e.g. after a server restart
    expect(lost.sessionRestarted).toBe(true);
    expect(lost.sessionId).not.toBe(UNKNOWN_ID);

    const reset = await chat({ message: 'Hello', sessionId: first.sessionId, resetExisting: true });
    expect(reset.sessionRestarted).toBe(false); // a deliberate reset is not a loss
  });

  it('sessionRestarted is also set on fixed replies', async () => {
    const res = await chat({ message: 'Can I see his resume?', sessionId: UNKNOWN_ID });
    expect(res.sessionRestarted).toBe(true);
  });
});

describe('progress stages', () => {
  const stagesOf = async (message, setup) => {
    setup?.();
    const seen = [];
    await chat({ message, onStage: (s) => seen.push(s) });
    return seen;
  };

  it('reports reading, writing, checking for a normal answer', async () => {
    const seen = await stagesOf('Does he know React?', () => askLlm('Tanmay works with React [skills].'));
    expect(seen).toEqual(['reading', 'writing', 'checking']);
  });

  it('reports revising (and checks again) when the first answer needed a correction', async () => {
    const seen = await stagesOf('Does he know Kubernetes?', () => {
      askLlm('Tanmay has deep Kubernetes experience [skills].');
      askLlm('Tanmay works with React and Node.js [skills].');
    });
    expect(seen).toEqual(['reading', 'writing', 'checking', 'revising', 'checking']);
  });

  it('reports no stages for fixed replies (nothing to wait for)', async () => {
    expect(await stagesOf('Hi there!')).toEqual([]);
  });

  it('a throwing onStage never breaks the answer', async () => {
    askLlm('Tanmay works with React [skills].');
    const res = await chat({ message: 'Does he know React?', onStage: () => { throw new Error('boom'); } });
    expect(res.reply).toBe('Tanmay works with React.');
  });
});
