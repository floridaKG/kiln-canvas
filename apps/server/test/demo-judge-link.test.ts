import { describe, expect, it } from 'vitest';
import { JUDGE_LINK_TTL_SECONDS, JUDGE_LINK_USES_DEFAULT, judgeLinkDefaults } from '../src/demo/judge-link.ts';

/**
 * The demo room's judge link is the submission's front door, so its defaults are a product
 * decision and are pinned here rather than left to whatever the seeder happens to read.
 */
describe('the demo judge link defaults', () => {
  it('lets a judge act: the default role is member, not observer', () => {
    const defaults = judgeLinkDefaults({});
    // A read-only room is a screenshot with extra steps; a judge has to be able to pin a
    // comment and propose a change. Approval is card-owner-only, so this confers no power
    // over anyone's work (proved in invites.test.ts).
    expect(defaults.role).toBe('member');
    expect(defaults.maxUses).toBe(JUDGE_LINK_USES_DEFAULT);
    expect(defaults.maxUses).toBeGreaterThan(1);
    expect(defaults.ttlSeconds).toBe(JUDGE_LINK_TTL_SECONDS);
  });

  it('still honours an explicit observer link, because a read-only share has a use', () => {
    expect(judgeLinkDefaults({ KILN_DEMO_JUDGE_ROLE: 'observer' }).role).toBe('observer');
  });

  it('refuses a role or count it does not understand instead of falling back', () => {
    expect(() => judgeLinkDefaults({ KILN_DEMO_JUDGE_ROLE: 'owner' })).toThrow(/KILN_DEMO_JUDGE_ROLE/);
    expect(() => judgeLinkDefaults({ KILN_DEMO_JUDGE_USES: '0' })).toThrow(/KILN_DEMO_JUDGE_USES/);
    expect(() => judgeLinkDefaults({ KILN_DEMO_JUDGE_USES: '1001' })).toThrow(/KILN_DEMO_JUDGE_USES/);
    expect(() => judgeLinkDefaults({ KILN_DEMO_JUDGE_USES: 'many' })).toThrow(/KILN_DEMO_JUDGE_USES/);
    expect(judgeLinkDefaults({ KILN_DEMO_JUDGE_USES: '3' }).maxUses).toBe(3);
  });
});
