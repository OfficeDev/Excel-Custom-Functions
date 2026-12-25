import * as assert from "assert";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { startDevServer, stopDevServer, waitForDevServer } from "../end-to-end/dev-server";

/* global describe, it, beforeEach, afterEach, require, setImmediate, process */

const https = require("https");
const childProcess = require("child_process");
const devCerts = require("office-addin-dev-certs/lib/httpsServerOptions");

describe("Dev server readiness", function () {
  const originalGet = https.get;
  const originalSpawn = childProcess.spawn;
  const originalExecFile = childProcess.execFile;
  const originalCertificates = devCerts.getHttpsServerOptions;

  beforeEach(function () {
    devCerts.getHttpsServerOptions = async () => ({ ca: "test-ca" });
    https.get = (_options: any, callback: any) => {
      const request = Object.assign(new EventEmitter(), { destroy: () => {} });
      setImmediate(() => {
        const response = Object.assign(new PassThrough(), { statusCode: 200 });
        callback(response);
        response.end("compiled resource");
      });
      return request;
    };
  });

  afterEach(function () {
    https.get = originalGet;
    childProcess.spawn = originalSpawn;
    childProcess.execFile = originalExecFile;
    devCerts.getHttpsServerOptions = originalCertificates;
  });

  it("waits for prebuilt public resources as well as the compiled taskpane", async function () {
    const requested = new Set<string>();
    const successfulGet = https.get;
    let attempts = 0;
    https.get = (options: any, callback: any) => {
      requested.add(options.path);
      assert.strictEqual(options.ca, "test-ca");
      attempts++;
      return successfulGet(options, (response: any) => {
        if (attempts <= 9 && options.path === "/public/functions.js") {
          response.statusCode = 404;
        }
        callback(response);
      });
    };
    await waitForDevServer(3000, "test-ca", 1000, 1);
    assert.ok(attempts > requested.size);
    for (const resource of [
      "/taskpane.html",
      "/taskpane.js",
      "/public/functions.js",
      "/public/functions.json",
      "/public/functions.html",
      "/public/polyfill.js",
    ]) {
      assert.ok(requested.has(resource));
    }
  });

  it("fails setup when a prebuilt resource is missing and names the build prerequisite", async function () {
    const successfulGet = https.get;
    https.get = (options: any, callback: any) =>
      successfulGet(options, (response: any) => {
        response.statusCode = options.path === "/public/functions.json" ? 404 : 200;
        callback(response);
      });
    await assert.rejects(waitForDevServer(3000, undefined, 50, 1), (error: Error) => {
      assert.ok(error.message.includes("Resources not ready: /public/functions.json"));
      assert.ok(error.message.includes("npm run build:dev"));
      return true;
    });
  });

  it("bounds stalled requests and destroys them", async function () {
    let destroyed = 0;
    https.get = () =>
      Object.assign(new EventEmitter(), {
        destroy: () => {
          destroyed++;
        },
      });
    await assert.rejects(waitForDevServer(3000, undefined, 50, 1), /Timed out/);
    assert.ok(destroyed > 0);
  });

  it("retries refused connections before the server starts listening", async function () {
    const successfulGet = https.get;
    let refused = false;
    https.get = (options: any, callback: any) => {
      if (!refused) {
        refused = true;
        const request = new EventEmitter();
        setImmediate(() => request.emit("error", new Error("ECONNREFUSED")));
        return request;
      }
      return successfulGet(options, callback);
    };
    await waitForDevServer(3000, undefined, 1000, 1);
    assert.strictEqual(refused, true);
  });

  it("opens a separate Windows console for both suites and stops its process tree", async function () {
    for (const debuggerTest of [false, true]) {
      const port = debuggerTest ? 3001 : 3000;
      let killed = false;
      const server = Object.assign(new EventEmitter(), {
        pid: 1234,
        exitCode: null,
        signalCode: null,
        kill: () => {
          killed = true;
          server.emit("exit", null, "SIGTERM");
          return true;
        },
      });
      childProcess.spawn = (command: string, args: string[], options: any) => {
        if (process.platform === "win32") {
          assert.strictEqual(command, process.env.ComSpec || "cmd.exe");
          assert.ok(args[3].startsWith(`start "Excel e2e dev server (${port})" /wait`));
          assert.ok(args[3].includes(`"--port" "${port}"`));
          assert.strictEqual(args[3].includes("testType=debugger"), debuggerTest);
          assert.strictEqual(options.stdio, "ignore");
        } else {
          assert.strictEqual(command, process.execPath);
          assert.strictEqual(args[args.indexOf("--port") + 1], String(port));
        }
        return server;
      };
      childProcess.execFile = (command: string, args: string[], options: any, callback: any) => {
        assert.strictEqual(command, "taskkill");
        assert.deepStrictEqual(args, ["/PID", "1234", "/T", "/F"]);
        assert.strictEqual(options.timeout, 10000);
        killed = true;
        server.emit("exit", null, "SIGTERM");
        callback(null);
      };
      await stopDevServer(await startDevServer(port, debuggerTest));
      assert.strictEqual(killed, true);
    }
  });

  it("reports server exit before readiness immediately", async function () {
    childProcess.spawn = () => {
      const server = Object.assign(new EventEmitter(), { exitCode: 1, signalCode: null });
      setImmediate(() => server.emit("exit", 1, null));
      return server;
    };
    await assert.rejects(startDevServer(3000), /exited before readiness.*code: 1/);
  });

  it("reports launch errors without waiting for the readiness timeout", async function () {
    childProcess.spawn = () => {
      const server = new EventEmitter();
      setImmediate(() => server.emit("error", new Error("Unable to spawn server")));
      return server;
    };
    await assert.rejects(startDevServer(3001, true), /Unable to spawn server/);
  });
});
