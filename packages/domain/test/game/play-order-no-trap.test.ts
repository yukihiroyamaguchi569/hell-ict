import { vi } from "vitest";

import { describePlayOrder } from "./play-order-cases.js";

/** A scenario with no trap stage: the penalties stay `none` all the way (checked in the cases). */
const steps = vi.hoisted(() => ["prologue", "s1", "final"] as const);

vi.mock("@hell-ict/content", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scenarioSteps: steps,
}));

describePlayOrder(steps);
