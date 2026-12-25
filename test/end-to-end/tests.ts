import * as assert from "assert";
import * as fs from "fs";
import { parseNumber } from "office-addin-cli";
import { AppType, startDebugging, stopDebugging } from "office-addin-debugging";
import { toOfficeApp } from "office-addin-manifest";
import { pingTestServer } from "office-addin-test-helpers";
import { closeDesktopApplication } from "./src/test-helpers";
import { connectToWebsocket, enableDebugging, pauseDebugging } from "./src/debugger-websocket";
import * as officeAddinTestServer from "office-addin-test-server";
import * as path from "path";
import { ChildProcess } from "child_process";
import { startDevServer, stopDevServer } from "./dev-server";

/* global process, describe, before, it, after, console */
const host: string = "excel";
const manifestPath = path.resolve(`${process.cwd()}/test/end-to-end/test-manifest.xml`);
const manifestPathDebugging = path.resolve(
  `${process.cwd()}/test/end-to-end/test-manifest-debugging.xml`
);
const port: number = 4201;
const testResultsTimeout: number = 180000;
const testDataFile: string = `${process.cwd()}/test/end-to-end/src/test-data.json`;
const testJsonData = JSON.parse(fs.readFileSync(testDataFile).toString());
const testServer = new officeAddinTestServer.TestServer(port);
let testValues: any = [];

describe("Test Excel Custom Functions", function () {
  describe("UI Tests", function () {
    let devServer: ChildProcess | undefined;
    let excelStarted = false;
    before(`Setup test environment and sideload ${host}`, async function () {
      this.timeout(0);
      // Start test server and ping to ensure it's started
      const testServerStarted = await testServer.startTestServer(true /* mochaTest */);
      const serverResponse = await pingTestServer(port);
      assert.strictEqual(serverResponse["status"], 200);
      assert.strictEqual(testServerStarted, true);

      // Wait for the taskpane and prebuilt custom-function resources before launching Excel.
      const devServerPort = parseNumber(process.env.npm_package_config_dev_server_port || 3000);
      assert.ok(devServerPort !== undefined, "Invalid dev server port");
      devServer = await startDevServer(devServerPort);
      const options = {
        appType: AppType.Desktop,
        app: toOfficeApp(host),
        devServerPort: devServerPort,
        enableDebugging: false,
      };
      await startDebugging(manifestPath, options);
      excelStarted = true;
    });
    describe("Get test results for custom functions and validate results", function () {
      it("should get results from the taskpane application", async function () {
        this.timeout(testResultsTimeout + 10000);
        // Expecting six result values + user agent
        let timeoutId!: ReturnType<typeof setTimeout>;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () =>
              reject(
                new Error(
                  `Timed out after ${testResultsTimeout / 1000}s waiting for test results. The Excel taskpane likely failed to initialize or encountered an unhandled error.`
                )
              ),
            testResultsTimeout
          );
        });

        try {
          testValues = await Promise.race([testServer.getTestResults(), timeoutPromise]);
        } finally {
          clearTimeout(timeoutId);
        }

        const errorResult = testValues.find((value: any) => value.name === "test-error");
        if (errorResult) {
          assert.fail(`Taskpane reported error: ${errorResult.value}`);
        }

        testValues = testValues.filter((value: any) => value.name !== "test-error");
        assert.ok(testValues.length > 0, "No test results received from Excel add-in");
        console.log(`User Agent: ${testValues[0].value}`);
        assert.strictEqual(testValues.length, 7);
      });
      it("ADD function should return expected value", async function () {
        assert.strictEqual(testJsonData.functions.ADD.result, testValues[1].value);
      });
      it("CLOCK function should return expected value", async function () {
        // Check that captured values are different to ensure the function is streaming
        assert.notStrictEqual(testValues[2].value, testValues[3].value);
        // Check if the returned string contains 'AM', 'PM', or 'GMT', indicating it's a time-stamp
        assert.strictEqual(
          testValues[2].value.includes(testJsonData.functions.CLOCK.result.amString) ||
            testValues[2].value.includes(testJsonData.functions.CLOCK.result.pmString) ||
            testValues[2].value.includes(testJsonData.functions.CLOCK.result.timeZoneString),
          true,
          "Found timestamp indicator string in first value '" + testValues[2].value + "'"
        );
        assert.strictEqual(
          testValues[3].value.includes(testJsonData.functions.CLOCK.result.amString) ||
            testValues[3].value.includes(testJsonData.functions.CLOCK.result.pmString) ||
            testValues[3].value.includes(testJsonData.functions.CLOCK.result.timeZoneString),
          true,
          "Found timestamp indicator string in second value '" + testValues[3].value + "'"
        );
      });
      it("INCREMENT function should return expected value", async function () {
        // Check that captured values are different to ensure the function is streaming
        assert.notStrictEqual(testValues[3].value, testValues[4].value);
        // Check to see that both captured streaming values are divisible by 4
        assert.strictEqual(0, testValues[4].value % testJsonData.functions.INCREMENT.result);
        assert.strictEqual(0, testValues[5].value % testJsonData.functions.INCREMENT.result);
      });
      it("LOG function should return expected value", async function () {
        assert.strictEqual(testJsonData.functions.LOG.result, testValues[6].value);
      });
    });
    after("Teardown test environment", async function () {
      this.timeout(0);
      try {
        const stopTestServer = await testServer.stopTestServer();
        assert.strictEqual(stopTestServer, true);
        if (excelStarted) {
          const applicationClosed = await closeDesktopApplication();
          assert.strictEqual(applicationClosed, true);
        }
      } finally {
        try {
          await stopDevServer(devServer);
        } finally {
          await stopDebugging(manifestPath);
        }
      }
    });
  });
  describe("Debugger Tests", function () {
    let devServer: ChildProcess | undefined;
    let excelStarted = false;
    before(`Setup test environment and sideload ${host}`, async function () {
      this.timeout(0);
      // Wait for the taskpane and prebuilt custom-function resources before launching Excel.
      const devServerPort: number = 3001;
      devServer = await startDevServer(devServerPort, true);
      const options = {
        appType: AppType.Desktop,
        app: toOfficeApp(host),
        devServerPort: devServerPort,
        enableDebugging: true,
      };
      await startDebugging(manifestPathDebugging, options);
      excelStarted = true;
    });
    describe("Test Debugger", function () {
      let ws: WebSocket | undefined;
      before("Open websocket connection to Debugger", async function () {
        this.timeout(60 * 1000);
        ws = await connectToWebsocket();
        assert.notStrictEqual(ws, undefined, "Unable to connect to the websocket.");
      });
      it("enable debugging", async function () {
        assert.ok(ws, "Websocket is not connected.");
        await enableDebugging(ws);
      });
      it("pause debugging", async function () {
        assert.ok(ws, "Websocket is not connected.");
        await pauseDebugging(ws);
      });
      after("Close websocket connection", async function () {
        if (ws) {
          ws.close();
        }
      });
    });
    after("Teardown test environment", async function () {
      this.timeout(0);
      try {
        if (excelStarted) {
          const applicationClosed = await closeDesktopApplication();
          assert.strictEqual(applicationClosed, true);
        }
      } finally {
        try {
          await stopDevServer(devServer);
        } finally {
          await stopDebugging(manifestPathDebugging);
        }
      }
    });
  });
});
