// Race even dependencies that do not implement AbortSignal. Promise.race owns
// late rejections; late read/network results cannot commit into the caller.
export async function abortableWait(work, signal) {
  signal.throwIfAborted();
  let abort;
  const canceled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work();
      }),
      canceled,
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
