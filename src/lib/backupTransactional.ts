export function runTransactionalRestore<T>(
  captureSnapshot: () => T,
  applyChanges: () => void,
  restoreSnapshot: (snapshot: T) => void,
): void {
  const snapshot = captureSnapshot();
  try {
    applyChanges();
  } catch (err) {
    try {
      restoreSnapshot(snapshot);
    } catch {
      // Best-effort rollback
    }
    throw err;
  }
}
