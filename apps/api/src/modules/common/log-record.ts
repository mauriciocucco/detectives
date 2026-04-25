export function createLogRecord(
  event: string,
  payload: Record<string, unknown>,
): string {
  return JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    ...payload,
  });
}
