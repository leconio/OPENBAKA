// An unrecognized error after handing a request to a transport is uncertain.
// Only local preflight or a structured, explicit rejection proves no submission.
export function deliveryFailure(error, attempted) {
  return !attempted || error?.submissionStatus === 'not-submitted' ? 'failed' : 'unknown';
}
