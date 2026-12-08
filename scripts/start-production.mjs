#!/usr/bin/env node
/**
 * Production supervisor launcher (W11.9).
 *
 * 1) Runs idempotent platform access migrations before booting the HTTP server.
 * 2) Spawns `.output/server/index.mjs` as a child process (PID > 1), so Linux
 *    does NOT ignore `SIGKILL` sent by `EventLoopWatchdog` on event-loop stalls
 *    when this container runs as PID 1 on Railway.
 * 3) Forwards `SIGTERM`, `SIGINT` and `SIGHUP` cleanly to the child process so
 *    Railway zero-downtime deploys preserve graceful shutdown.
 */
import { spawn } from "node:child_process";

const SIGNAL_EXIT_CODES = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGKILL: 137,
  SIGTERM: 143,
};

function runChild(scriptPath, extraArgs = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...extraArgs], {
      stdio: "inherit",
      env: process.env,
    });

    const forwardSignal = (signal) => {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill(signal);
        } catch {
          // Child already exited
        }
      }
    };

    const onSigTerm = () => forwardSignal("SIGTERM");
    const onSigInt = () => forwardSignal("SIGINT");
    const onSigHup = () => forwardSignal("SIGHUP");

    process.on("SIGTERM", onSigTerm);
    process.on("SIGINT", onSigInt);
    process.on("SIGHUP", onSigHup);

    const cleanup = () => {
      process.off("SIGTERM", onSigTerm);
      process.off("SIGINT", onSigInt);
      process.off("SIGHUP", onSigHup);
    };

    child.on("error", (err) => {
      cleanup();
      console.error(`[StartProduction] Falha ao iniciar ${scriptPath}:`, err);
      resolve({ code: 1, signal: null });
    });

    child.on("exit", (code, signal) => {
      cleanup();
      resolve({ code, signal });
    });
  });
}

async function main() {
  const migration = await runChild("scripts/apply-platform-access-migration.mjs");
  if (migration.signal || (migration.code ?? 0) !== 0) {
    const exitCode =
      migration.code ??
      (migration.signal ? SIGNAL_EXIT_CODES[migration.signal] ?? 1 : 1);
    console.error(
      `[StartProduction] Migração encerrada com falha (code=${migration.code}, signal=${migration.signal}). Abortando boot.`,
    );
    process.exit(exitCode);
  }

  const server = await runChild(".output/server/index.mjs");
  if (server.signal) {
    const exitCode = SIGNAL_EXIT_CODES[server.signal] ?? 1;
    console.error(
      `[StartProduction] Servidor encerrado por sinal ${server.signal} (exitCode=${exitCode}).`,
    );
    process.exit(exitCode);
  }
  process.exit(server.code ?? 0);
}

main().catch((err) => {
  console.error("[StartProduction] Erro fatal no launcher:", err);
  process.exit(1);
});
