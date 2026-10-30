export interface Review { queue: string[]; deferred: string[]; remainder: string[] }
export function startReview(ids: string[]): Review {
  return { queue: [...new Set(ids)], deferred: [], remainder: [] };
}
export function reviewStep(review: Review, action: "complete" | "later"): Review {
  const [id, ...queue] = review.queue;
  if (!id) return review;
  if (action === "complete") return { ...review, queue };
  if (review.deferred.includes(id)) return { ...review, queue, remainder: [...review.remainder, id] };
  return { ...review, queue: [...queue, id], deferred: [...review.deferred, id] };
}
export function reconcileReview(review: Review, pending: string[]): Review {
  const valid = new Set(pending);
  // Remote additions enter at the end. Existing top identity does not jump.
  const known = new Set([...review.queue, ...review.deferred, ...review.remainder]);
  return {
    queue: [...review.queue.filter((id) => valid.has(id)), ...pending.filter((id) => !known.has(id))],
    deferred: review.deferred.filter((id) => valid.has(id)),
    remainder: review.remainder.filter((id) => valid.has(id)),
  };
}
export function gesturePhase(dx: number, dy: number, locked: "horizontal" | "vertical" | null) {
  if (locked) return locked;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return null;
  return Math.abs(dx) > Math.abs(dy) * 1.25 ? "horizontal" : "vertical";
}
