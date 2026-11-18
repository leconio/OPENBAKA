// Admission is immediate, but conversational replies belong to the foreground
// model. Keep receipt identity and routing without emitting a canned message.
export function taskReceipt(mode = 'new') {
  return {
    createdAt: new Date().toISOString(),
    mode,
  };
}
