import { createMachine, Coremachine, assign, and, not } from "../index.ts";
import { expectType } from "tsd";

const machine = createMachine({
  initial: "idle",
  context: { count: 0, name: "test" },
  types: {
    events: {} as {
      START: undefined;
      SET_NAME: string;
      SET_COUNT: number | undefined;
    },
  },
  guards: {
    isNamed: ({ context }) => {
      expectType<string>(context.name);
      return context.name.length > 0;
    },
  },
  states: {
    idle: {
      tags: ["waiting"],
      entry: ({ context, event }) => {
        expectType<number>(context.count);
        expectType<"START" | "SET_NAME" | "SET_COUNT">(event.type);
      },
      on: {
        START: {
          target: "running",
          guard: and([
            "isNamed",
            not(({ context }) => {
              expectType<any>(context);
              return false;
            }),
          ]),
          actions: [
            ({ context, event }) => {
              expectType<number>(context.count);
              expectType<"START">(event.type);
              expectType<undefined>(event.value);
            },
            assign({ count: ({ context }) => context.count + 1 }),
          ],
        },
      },
    },
    running: {
      on: {
        SET_NAME: {
          target: "idle",
          guard: ({ event }) => {
            expectType<"SET_NAME">(event.type);
            return event.value.length > 0;
          },
          actions: assign({ name: ({ event }) => event.value }),
        },
        SET_COUNT: {
          actions: assign({ count: ({ event }) => event.value ?? 0 }),
        },
      },
    },
  },
});

expectType<{ count: number; name: string }>(machine.context);

declare const cm: Coremachine<typeof machine>;

expectType<"idle" | "running">(cm.state);
expectType<{ count: number; name: string }>(cm.context);
expectType<boolean>(cm.hasTag("waiting"));
expectType<string[]>(cm.tags);
expectType<Array<"START" | "SET_NAME" | "SET_COUNT">>(
  cm.getAvailableActions(),
);

cm.on("data", (msg) => {
  expectType<"idle" | "running">(msg.state);
  expectType<{ count: number; name: string }>(msg.context);
});

async function usage() {
  await cm.action("START");
  await cm.action("SET_NAME", "hi");
  await cm.action("SET_COUNT", undefined);

  const result = await cm.action("SET_COUNT", 3);
  expectType<"idle" | "running">(result.state);

  // @ts-expect-error unknown event name
  await cm.action("NOPE");
  // @ts-expect-error wrong payload type
  await cm.action("SET_NAME", 1);
  // @ts-expect-error missing required payload
  await cm.action("SET_NAME");
  // @ts-expect-error event declares no payload
  await cm.action("START", 1);
}

export { usage };
