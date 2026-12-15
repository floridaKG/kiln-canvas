import { z } from 'zod';

/**
 * The full v1 scope vocabulary. A scoped token carries a subset; capability
 * checks resolve an action to exactly one of these.
 */
export const Scope = z.enum([
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
  'state:write',
  /**
   * Pinning a comment as a share link's guest. No role carries it: a member pins
   * through `revision:propose`, and this exists so a share token can pin without
   * being able to propose anything.
   */
  'comment:pin',
]);
export type Scope = z.infer<typeof Scope>;
