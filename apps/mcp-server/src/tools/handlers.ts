/**
 * Presentation layer.
 *
 * Only one tool carries participant-authored prose: `read_object` returns
 * `PinComment[]`. Each body is replaced by its framed, sanitised block before
 * anything leaves the process — there is exactly one representation of a comment
 * body in a response, so no raw copy can reach a model by a second path. The
 * response is also emitted without `structuredContent`.
 */

import { frameUntrustedComments, type FramedComment } from "../comments/frame.js";
import type { ReadObjectOutput } from "../protocol/contract.js";

export interface PresentedReadObject extends Omit<ReadObjectOutput, "comments"> {
  /** Each `body` is a framed `<untrusted_comment …>` block, never raw prose. */
  comments: FramedComment[];
  /** Notice and count only: the blocks live in `comments[].body`. */
  untrustedComments: { notice: string; count: number };
}

export function presentReadObject(output: ReadObjectOutput): PresentedReadObject {
  const { comments, ...rest } = output;
  const framed = frameUntrustedComments(comments);
  return {
    ...rest,
    comments: comments.map((comment, index) => ({
      ...comment,
      body: framed.blocks[index] as string,
    })),
    untrustedComments: { notice: framed.notice, count: framed.count },
  };
}
