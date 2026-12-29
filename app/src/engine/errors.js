/**
 * Errors a visitor can act on. Anything else that goes wrong in a worker leaves
 * its WASM state suspect, so the worker reports it as fatal and is replaced.
 */
export class ExpectedError extends Error {}

/** Plain words for a failure inside a codec. */
export function explainFailure(err, label) {
  if (err instanceof ExpectedError) return err.message;
  const msg = String(err?.message || err);
  if (/fetch|import|network|loading|load failed/i.test(msg)) {
    return `Could not load the ${label} encoder. Check your connection and try again.`;
  }
  return `The ${label} encoder could not handle this picture. Try a smaller Resize, or another format.`;
}
