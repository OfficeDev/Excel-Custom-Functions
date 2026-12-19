/* global setTimeout */

export async function readCalculatedValue(
  readValue: () => Promise<any>,
  formula: string,
  timeout: number = 30000,
  retryInterval: number = 1000
): Promise<any> {
  const deadline = Date.now() + timeout;
  let value: any;
  do {
    value = await readValue();
    if (value !== "#BUSY!" && value !== "#CALC!") {
      return value;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryInterval, remaining)));
  } while (Date.now() < deadline);

  throw new Error(
    `Timed out waiting for ${formula} to finish calculating. Last cell value: ${value}`
  );
}
