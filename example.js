import Corestore from "corestore";
import fs from "node:fs";
import os from "node:os";
import { Coremachine, createMachine, assign } from "./dist/index.js";

const todoMachine = createMachine({
  initial: "idle",
  context: { todos: [], filter: "all" },
  guards: {
    isEmpty: ({ context }) => context.todos.length === 0,
  },
  actors: {
    save: async ({ input }) => ({ saved: input.todos.length }),
  },
  states: {
    idle: {
      tags: ["isIdle"],
      on: {
        "todo.add": {
          target: "idle",
          actions: assign({
            todos: ({ context, event }) => [
              ...context.todos,
              { id: Math.random().toString(), text: event.value.text, completed: false },
            ],
          }),
        },
        "todo.submit": [
          { guard: "isEmpty", target: "idle" },
          { target: "saving" },
        ],
      },
    },
    saving: {
      tags: ["isSaving"],
      invoke: {
        src: "save",
        input: ({ context }) => ({ todos: context.todos }),
        onDone: { target: "idle" },
        onError: { target: "idle" },
      },
    },
  },
});

const store = new Corestore(fs.mkdtempSync(os.tmpdir() + "/cm-"));
const cm = new Coremachine(
  store.get({ name: "coremachine", valueEncoding: "json" }),
  todoMachine,
);

cm.on("data", (msg) => {
  console.log("state changed!", msg);
});

function settles(state) {
  return new Promise((resolve) => {
    const onData = (msg) => {
      if (msg.state !== state) return;
      cm.off("data", onData);
      resolve(msg);
    };
    cm.on("data", onData);
  });
}

await cm.action("todo.add", { text: "hello!" });

const saved = settles("idle");
await cm.action("todo.submit");
await saved;

await cm.destroy();
