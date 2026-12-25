import * as assert from "assert";
import { readCalculatedValue } from "../end-to-end/src/calculation";

/* global describe, it */

describe("Custom-function calculation polling", function () {
  it("waits through BUSY and CALC until ADD returns a calculated result", async function () {
    const values = ["#BUSY!", "#BUSY!", "#CALC!", 7];
    let reads = 0;
    const result = await readCalculatedValue(
      async () => values[reads++],
      "=CONTOSO.ADD(5,2)",
      1000,
      1
    );
    assert.strictEqual(result, 7);
    assert.strictEqual(reads, 4);
  });

  it("reports the formula and last value when calculation stays busy", async function () {
    await assert.rejects(
      readCalculatedValue(async () => "#BUSY!", "=CONTOSO.ADD(5,2)", 30, 1),
      /Timed out waiting for =CONTOSO\.ADD\(5,2\).*Last cell value: #BUSY!/
    );
  });

  it("does not hide permanent errors or text containing BUSY", async function () {
    for (const value of ["#VALUE!", "message containing #BUSY!"]) {
      assert.strictEqual(
        await readCalculatedValue(async () => value, "=CONTOSO.LOG()", 1000, 1),
        value
      );
    }
  });
});
