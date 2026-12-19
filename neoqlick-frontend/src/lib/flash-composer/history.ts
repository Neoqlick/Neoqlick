/**
 * The composer pushes one history entry per step after the camera (the editor, the share sheet), so
 * Back goes back one step. Leaving for good undoes them first (`history.go(-depth)`), so Back from
 * wherever the person lands is the page before the composer, never the composer.
 */
export type HistoryLike = {
  go(delta: number): void;
};
export type LeaveEnv = {
  history: HistoryLike;
  addPopstate(listener: () => void): () => void;
  setTimer(callback: () => void, ms: number): () => void;
};

/** Runs `then` once the composer's entries are undone (or after a second, if the browser ignores `go`). */
export function unwind(depth: number, env: LeaveEnv, then: () => void): void {
  if (depth <= 0) return then();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    removeListener();
    cancelTimer();
    then();
  };
  const removeListener = env.addPopstate(finish);
  const cancelTimer = env.setTimer(finish, 1000);
  env.history.go(-depth);
}
