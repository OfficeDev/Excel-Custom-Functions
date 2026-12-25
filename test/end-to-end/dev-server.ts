import * as childProcess from "child_process";
import * as https from "https";
import * as path from "path";
import { getHttpsServerOptions } from "office-addin-dev-certs";

/* global process, require, AbortController, setTimeout, clearTimeout */

const resources = [
  "/taskpane.html",
  "/taskpane.js",
  "/polyfill.js",
  "/commands.html",
  "/commands.js",
  "/public/functions.html",
  "/public/functions.js",
  "/public/functions.json",
  "/public/polyfill.js",
];

export async function startDevServer(
  port: number,
  debuggerTest: boolean = false
): Promise<childProcess.ChildProcess> {
  const { ca } = await getHttpsServerOptions();
  const args = [
    require.resolve("webpack-cli/bin/cli.js"),
    "serve",
    "--mode",
    "development",
    "--config",
    path.resolve(__dirname, "webpack.config.js"),
    "--port",
    String(port),
  ];
  if (debuggerTest) {
    args.push("--env", "testType=debugger");
  }
  const server =
    process.platform === "win32"
      ? childProcess.spawn(
          process.env.ComSpec || "cmd.exe",
          [
            "/d",
            "/s",
            "/c",
            `start "Excel e2e dev server (${port})" /wait ${[process.execPath, ...args]
              .map((argument) => `"${argument}"`)
              .join(" ")}`,
          ],
          { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }
        )
      : childProcess.spawn(process.execPath, args, { stdio: "inherit" });
  const controller = new AbortController();
  server.once("error", (error) => controller.abort(error));
  server.once("exit", (code, signal) =>
    controller.abort(
      new Error(
        `Dev server on port ${port} exited before readiness (code: ${code}, signal: ${signal}).`
      )
    )
  );

  try {
    await waitForDevServer(port, ca, 120000, 1000, controller.signal);
    return server;
  } catch (error) {
    await stopDevServer(server);
    throw error;
  }
}

export async function stopDevServer(server: childProcess.ChildProcess | undefined): Promise<void> {
  if (!server || server.exitCode !== null || server.signalCode !== null || !server.pid) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = 10000;
    const timer = setTimeout(
      () =>
        finish(
          new Error(`Timed out stopping dev server process ${server.pid} after ${timeout}ms.`)
        ),
      timeout
    );
    const finish = (error?: Error) => {
      clearTimeout(timer);
      server.removeListener("exit", onExit);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const onExit = () => {
      finish();
    };
    server.once("exit", onExit);
    try {
      if (process.platform === "win32") {
        childProcess.execFile(
          "taskkill",
          ["/PID", String(server.pid), "/T", "/F"],
          { timeout },
          (error) => {
            if (error) {
              finish(error);
            }
          }
        );
      } else if (!server.kill()) {
        finish(new Error(`Unable to stop dev server process ${server.pid}.`));
      }
    } catch (error) {
      finish(error as Error);
    }
  });
}

export async function waitForDevServer(
  port: number,
  ca: https.RequestOptions["ca"],
  timeout: number = 120000,
  retryInterval: number = 1000,
  signal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + timeout;
  let pending = resources.slice();
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const ready = await Promise.all(
      resources.map((resource) =>
        isResourceReady(port, resource, ca, deadline - Date.now(), signal)
      )
    );
    signal?.throwIfAborted();
    pending = resources.filter((_, index) => !ready[index]);
    if (pending.length === 0) {
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(retryInterval, remaining)));
    }
  }
  signal?.throwIfAborted();
  throw new Error(
    `Timed out after ${timeout / 1000}s waiting for https://localhost:${port}. Resources not ready: ${pending.join(", ")}. Run npm run build:dev before npm run test:e2e.`
  );
}

function isResourceReady(
  port: number,
  resource: string,
  ca: https.RequestOptions["ca"],
  timeout: number,
  signal?: AbortSignal
): Promise<boolean> {
  return new Promise((resolve) => {
    const request = https.get(
      { hostname: "localhost", port, path: resource, ca, agent: false },
      (response) => {
        response.on("error", () => finish(false));
        response.on("end", () => finish(response.statusCode === 200));
        response.resume();
      }
    );
    const timer = setTimeout(
      () => {
        finish(false);
        request.destroy();
      },
      Math.max(1, timeout)
    );

    function finish(ready: boolean) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(ready);
    }

    function abort() {
      finish(false);
      request.destroy();
    }

    request.on("error", () => finish(false));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
    }
  });
}
