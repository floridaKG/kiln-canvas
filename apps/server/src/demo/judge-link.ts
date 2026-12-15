import { InviteRole } from '../schemas.ts';

/**
 * What the demo room's judge link is worth.
 *
 * The judge link is the submission's front door: one URL, many reviewers. It confers
 * `member`, not `observer`, because a read-only room is a screenshot with extra steps —
 * a judge has to be able to pin a comment and propose a change to see the product work.
 * That is safe by the capability rules rather than by the role: approval and decline are
 * card-owner-only (proven in `apps/server/test/invites.test.ts`), so a member link cannot
 * promote anyone's work, and the owner can revoke the link at any time.
 *
 * The count and the lifetime are bounded on purpose: a link that leaks is worth at most
 * `maxUses` joins, and expires with the submission.
 */
export type JudgeLinkDefaults = {
  readonly role: 'member' | 'observer';
  readonly maxUses: number;
  readonly ttlSeconds: number;
};

export const JUDGE_LINK_USES_DEFAULT = 200;
export const JUDGE_LINK_TTL_SECONDS = 30 * 86_400;
const MAX_USES_CEILING = 1000;

/**
 * The defaults, with the two environment overrides the seeder documents. An invalid value
 * is an error rather than a silent fallback: a demo link with an unintended role or bound
 * is exactly the kind of thing nobody notices until a judge cannot act.
 */
export function judgeLinkDefaults(
  env: Readonly<Record<string, string | undefined>> = process.env,
): JudgeLinkDefaults {
  return {
    role: judgeRole(env['KILN_DEMO_JUDGE_ROLE']),
    maxUses: judgeUses(env['KILN_DEMO_JUDGE_USES']),
    ttlSeconds: JUDGE_LINK_TTL_SECONDS,
  };
}

function judgeRole(raw: string | undefined): 'member' | 'observer' {
  if (raw === undefined || raw.trim() === '') return 'member';
  const parsed = InviteRole.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`KILN_DEMO_JUDGE_ROLE must be member or observer, got ${raw}`);
  }
  return parsed.data;
}

function judgeUses(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return JUDGE_LINK_USES_DEFAULT;
  const uses = Number(raw);
  if (!Number.isInteger(uses) || uses < 1 || uses > MAX_USES_CEILING) {
    throw new Error(`KILN_DEMO_JUDGE_USES must be an integer between 1 and ${MAX_USES_CEILING}, got ${raw}`);
  }
  return uses;
}
