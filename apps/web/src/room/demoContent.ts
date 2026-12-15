import {
  CheckId,
  ItemId,
  type BriefContent,
  type PrototypeContent,
  type TasksContent,
} from '@kiln/protocol';

const item = (id: string) => ItemId.parse(id);
const check = (id: string) => CheckId.parse(id);

/**
 * Demo board content, as real protocol content values. The server assigns ids,
 * placement metadata and revisions; this only describes what the cards say.
 */
export function demoCardContents(): [BriefContent, PrototypeContent, TasksContent] {
  const brief: BriefContent = {
    type: 'brief',
    title: 'Onboarding redesign',
    bodyMarkdown: [
      '## The problem',
      'New accounts drop at step two: the form asks for **seven fields** before it shows any value.',
      '',
      '## What we are testing',
      '- A three-step signup with the value shown up front',
      '- A single primary action per screen',
      '',
      'Ship a clickable mock first, then wire the real flow.',
    ].join('\n'),
    goals: [
      { id: item('itm_goal1'), label: 'Cut signup to three steps', done: false },
      { id: item('itm_goal2'), label: 'Show product value on step one', done: true },
    ],
    constraints: [
      { id: item('itm_cons1'), label: 'Holds up at 390px', done: true },
      { id: item('itm_cons2'), label: 'Body text passes 4.5:1 contrast', done: true },
    ],
    openQuestions: [{ id: item('itm_ques1'), label: 'Do we need SSO at launch?', done: false }],
  };

  const prototype: PrototypeContent = {
    type: 'prototype',
    title: 'Signup — hero step',
    source: {
      html: [
        '<main class="shell">',
        '  <section class="card">',
        '    <p class="eyebrow">Kiln demo</p>',
        '    <h1>Start your first board</h1>',
        '    <p class="lede">Mock up a project, invite your agent, and ship a reviewed revision.</p>',
        '    <form id="signup">',
        '      <label for="email">Work email</label>',
        '      <input id="email" type="email" placeholder="you@studio.com" required />',
        '      <button type="submit" data-testid="cta">Create my board</button>',
        '    </form>',
        '    <p class="fineprint" id="fineprint">No credit card. Two minutes to your first revision.</p>',
        '  </section>',
        '</main>',
      ].join('\n'),
      css: [
        '* { box-sizing: border-box; }',
        'body { margin: 0; font-family: "Inter", system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }',
        '.shell { min-height: 100vh; display: grid; place-items: center; padding: 32px 20px; }',
        // The static evaluator reads longhand `background-color`, not the `background`
        // shorthand, so the contrast check needs the longhand to resolve.
        '.card { width: 100%; max-width: 560px; color: #1d2430; background-color: #fffdf8; border: 1px solid #ded7c8; border-radius: 14px; padding: 32px; }',
        '.eyebrow { text-transform: uppercase; letter-spacing: .18em; font-size: 10px; color: #a04b2a; margin: 0 0 12px; }',
        'h1 { font-family: Georgia, serif; font-size: 30px; line-height: 1.15; margin: 0 0 10px; }',
        '.lede { color: #55606f; font-size: 14px; line-height: 1.6; margin: 0 0 24px; }',
        'label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px; }',
        'input { width: 100%; padding: 12px 14px; border: 1px solid #cfc8b8; border-radius: 8px; font-size: 14px; background: #fff; }',
        'input:focus { outline: 2px solid #2f5d8a; outline-offset: 1px; }',
        'button { width: 100%; margin-top: 12px; padding: 13px 16px; border: 0; border-radius: 8px; background: #1d2430; color: #f7f4ec; font-size: 14px; font-weight: 600; cursor: pointer; }',
        'button:hover { background: #2f3a4a; }',
        '.fineprint { margin: 16px 0 0; font-size: 12px; color: #6b7280; }',
        '.done { color: #1f7a4d; font-weight: 600; }',
      ].join('\n'),
      js: [
        "const form = document.getElementById('signup');",
        "const fineprint = document.getElementById('fineprint');",
        "form.addEventListener('submit', (event) => {",
        '  event.preventDefault();',
        "  fineprint.textContent = 'Check your inbox — your board is being prepared.';",
        "  fineprint.className = 'fineprint done';",
        '});',
      ].join('\n'),
    },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: check('chk_err01'), label: 'No console errors', maxErrors: 0 },
      {
        kind: 'overflow',
        checkId: check('chk_ovf01'),
        label: 'No horizontal overflow at 390px',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
      {
        kind: 'contrast',
        checkId: check('chk_con01'),
        label: 'Body text ≥ 4.5:1',
        selector: '.card',
        minRatio: 4.5,
      },
      {
        kind: 'dom-assertion',
        checkId: check('chk_dom01'),
        label: 'Primary CTA present',
        selector: 'button',
        assertion: 'exists',
      },
    ],
  };

  const tasks: TasksContent = {
    type: 'tasks',
    title: 'Build plan',
    rows: [
      {
        id: item('itm_task1'),
        title: 'Build the responsive hero step',
        owner: null,
        status: 'in_progress',
        acceptanceCriteria: [{ id: item('itm_acc1'), label: 'Renders at 390px', done: false }],
      },
      {
        id: item('itm_task2'),
        title: 'Wire the agent review handoff',
        owner: null,
        status: 'todo',
        acceptanceCriteria: [],
      },
      {
        id: item('itm_task3'),
        title: 'Instrument step-level analytics',
        owner: null,
        status: 'done',
        acceptanceCriteria: [{ id: item('itm_acc2'), label: 'Events fire in order', done: true }],
      },
    ],
  };

  return [brief, prototype, tasks];
}
