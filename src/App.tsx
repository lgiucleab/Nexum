/**
 * Root component. In phase 0 it shows the debug screen used to validate the
 * spikes; phase 1 replaces it with the real sidebar + session layout.
 */
import { DebugScreen } from "./features/debug/DebugScreen";

/** Top-level application shell. */
export default function App() {
  return <DebugScreen />;
}
