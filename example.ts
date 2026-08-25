import Corestore from "corestore";
import fs from "node:fs";
import os from "node:os";
import { createMachine, Coremachine, assign, and, not } from "./index.ts";

const counterMachine = createMachine({
  initial: "idle",
  context: { count: 0, running: false, savedAt: 0, error: "" },
  types: {} as {
    events: {
      start: { by: number };
      increment: undefined;
      stop: { finalCount?: number };
    };
  },
  guards: {
    atLimit: ({ context }) => context.count >= 3,
    isZero: ({ context }) => context.count === 0,
  },
  actors: {
    persist: async ({ input }) => {
      await new Promise((r) => setTimeout(r, 10));
      if (input.count < 0) throw new Error("cannot persist a negative count");
      return { savedAt: input.count };
    },
  },
  states: {
    idle: {
      tags: ["isIdle"],
      on: {
        start: [
          {
            guard: and(["isZero", not("atLimit")]),
            target: "running",
            actions: assign({
              running: () => true,
              count: ({ event }) => event.value.by,
            }),
          },
          { target: "running", actions: assign({ running: () => true }) },
        ],
      },
    },
    running: {
      tags: ["isRunning"],
      entry: ({ context }) => console.log("entered running", context.count),
      exit: () => console.log("leaving running"),
      on: {
        increment: {
          actions: assign({ count: ({ context }) => context.count + 1 }),
        },
        stop: {
          target: "saving",
          actions: assign({
            running: () => false,
            count: ({ context, event }) =>
              event.value.finalCount ?? context.count,
          }),
        },
      },
      always: [
        {
          guard: "atLimit",
          target: "idle",
          actions: assign({ running: () => false, count: () => 0 }),
        },
      ],
    },
    saving: {
      tags: ["isSaving"],
      invoke: {
        src: "persist",
        input: ({ context }) => ({ count: context.count }),
        onDone: {
          target: "idle",
          actions: assign({
            savedAt: ({ event }) => event.output.savedAt,
            error: () => "",
          }),
        },
        onError: {
          target: "idle",
          actions: assign({ error: ({ event }) => event.error.message }),
        },
      },
    },
  },
});

function settles(cm: Coremachine<typeof counterMachine>, state: string) {
  return new Promise((resolve) => {
    const onData = (msg: { state: string }) => {
      if (msg.state !== state) return;
      cm.off("data", onData);
      resolve(msg);
    };
    cm.on("data", onData);
  });
}

async function main() {
  const store = new Corestore(fs.mkdtempSync(os.tmpdir() + "/cm-"));
  const cm = new Coremachine(
    store.get({ name: "counter", valueEncoding: "json" }),
    counterMachine,
  );

  cm.resume();

  await cm.action("start", { by: 1 });
  console.log(cm.state, cm.context, cm.tags);

  await cm.action("increment");
  await cm.action("increment");
  console.log(cm.state, cm.context, "auto-stopped by always at limit 3");

  await cm.action("start", { by: 2 });
  await cm.action("stop", { finalCount: 7 });
  console.log("invoke pending:", cm.state, cm.hasTag("isSaving"));

  await settles(cm, "idle");
  console.log("invoke onDone:", cm.state, cm.context);

  await cm.action("start", { by: 1 });
  await cm.action("start", { by: -1 });
  await cm.action("stop", {});
  await settles(cm, "idle");
  console.log("invoke onError:", cm.state, cm.context);

  await cm.backward();
  console.log("after backward:", cm.state, cm.context);

  await cm.destroy();
}

main();
