/**
 * Fixed-interval polling helper shared by services that need a recurring check.
 * Services should use this instead of calling the timer API directly so that
 * every polling loop is started and cancelled in one place.
 */

export type StopPolling = () => void;

/**
 * Runs `task` every `intervalMs` milliseconds until the returned function is called.
 * The task may be async; rejections are swallowed here, so the task must handle its own errors.
 */
export function startPolling(task: () => void | Promise<void>, intervalMs: number): StopPolling {
  const handle = setInterval(() => {
    void task();
  }, intervalMs);

  return () => {
    clearInterval(handle);
  };
}
