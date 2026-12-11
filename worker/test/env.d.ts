/** Types the test env with this Worker's bindings plus the test migrations. */
import type { Env as WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
      /** The desktop app's sign-in scope, read from its source by vitest.config.ts. */
      DESKTOP_SCOPE: string;
    }
  }
}
