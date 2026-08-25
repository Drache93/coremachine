import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Corestore from "corestore";
import { createMachine, Coremachine, assign, and, or, not } from "../index.ts";

test("initial entry runs on open, empty core stays empty", async (t) => {
  let entered = 0;
  const machine = createMachine({
    initial: "idle",
    context: { x: 0 },
    states: {
      idle: {
        entry: () => {
          entered++;
        },
      },
    },
  });
  const { cm, core } = setup(t, machine);

  await open(cm);
  assert.equal(entered, 1);
  assert.equal(cm.isEmpty, true);
});

test("dotted event, target-only transition appends row and pushes data", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { n: 0 },
    states: {
      a: { on: { "go.now": { target: "b" } } },
      b: {},
    },
  });
  const { cm, core } = setup(t, machine);

  const pushed: any[] = [];
  cm.on("data", (m: any) => pushed.push(m));
  const res = await cm.action("go.now" as any);
  assert.equal(res.state, "b");
  assert.equal(core.length, 1);
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], {
    previousState: "a",
    state: "b",
    context: { n: 0 },
    tags: undefined,
  });
});

test("named guard blocks then allows", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { ok: false },
    states: {
      a: { on: { GO: { target: "b", guard: "isOk" } } },
      b: {},
    },
    guards: { isOk: ({ context }) => context.ok },
  });
  const { cm, core } = setup(t, machine);

  await cm.action("GO" as any);
  assert.equal(cm.state, "a");
  assert.equal(core.length, 0);
  cm.context.ok = true;
  await cm.action("GO" as any);
  assert.equal(cm.state, "b");
  assert.equal(core.length, 1);
});

test("guard combinators: and/or/not, nested, inline fn", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { x: 1, y: 1 },
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            guard: and([
              ({ context }: any) => context.x === 1,
              or([({ context }: any) => context.y === 99, not("yIsOne")]),
            ]),
          },
        },
      },
      b: {},
    },
    guards: { yIsOne: ({ context }) => context.y === 1 },
  });
  const { cm } = setup(t, machine);

  await cm.action("GO" as any);
  assert.equal(cm.state, "a");
  cm.context.y = 2;
  await cm.action("GO" as any);
  assert.equal(cm.state, "b");
});

test("candidate array: first guard wins, guardless default", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { n: 0 },
    states: {
      a: {
        on: {
          GO: [
            { target: "hi", guard: ({ context }) => context.n > 5 },
            { target: "lo" },
          ],
        },
      },
      hi: {},
      lo: {},
    },
  });
  const c1 = setup(t, machine);
  const cm1 = c1.cm;
  await cm1.action("GO" as any);
  assert.equal(cm1.state, "lo");
  await cm1.destroy();
  await c1.store.close();

  const c2 = setup(t, machine);
  const cm2 = c2.cm;
  cm2.context.n = 10;
  await cm2.action("GO" as any);
  assert.equal(cm2.state, "hi");
});

test("always chain 2 hops in one action, +3 rows", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: { on: { GO: { target: "b" } } },
      b: { always: { target: "c" } },
      c: { always: { target: "d" } },
      d: {},
    },
  });
  const { cm, core } = setup(t, machine);

  await cm.action("GO" as any);
  assert.equal(cm.state, "d");
  assert.equal(core.length, 3);
});

test("always cycle throws after hop limit", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: { on: { GO: { target: "x" } } },
      x: { always: { target: "y" } },
      y: { always: { target: "x" } },
    },
  });
  const { cm } = setup(t, machine);

  await assert.rejects(() => cm.action("GO" as any), /exceeded/);
});

test("action ref forms run in order", async (t) => {
  const order: string[] = [];
  const machine = createMachine({
    initial: "a",
    context: { staticVal: 0, dynVal: 0 },
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            actions: [
              () => {
                order.push("inline");
              },
              "named",
              { type: "withStatic", params: 5 },
              { type: "withDyn", params: ({ event }: any) => event.value },
            ],
          },
        },
      },
      b: {},
    },
    actions: {
      named: () => {
        order.push("named");
      },
      withStatic: ({ context, params }) => {
        order.push("static:" + params);
        context.staticVal = params;
      },
      withDyn: ({ context, params }) => {
        order.push("dyn:" + params);
        context.dynVal = params;
      },
    },
  });
  const { cm } = setup(t, machine);

  await cm.action("GO" as any, 7 as any);
  assert.deepEqual(order, ["inline", "named", "static:5", "dyn:7"]);
  assert.equal(cm.context.staticVal, 5);
  assert.equal(cm.context.dynVal, 7);
});

test("assign object form and plain mutating fn both update context", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { count: 0, label: "x" },
    states: {
      a: {
        on: {
          GO: {
            target: "a",
            actions: [
              assign({ count: ({ context }) => context.count + 1 }),
              ({ context }: any) => {
                context.label = "y";
              },
            ],
          },
        },
      },
    },
  });
  const { cm } = setup(t, machine);

  await cm.action("GO" as any);
  assert.equal(cm.context.count, 1);
  assert.equal(cm.context.label, "y");
});

test("invoke happy path: actors src, input, onDone", async (t) => {
  const machine = createMachine({
    initial: "loading",
    context: { result: 0 as any },
    states: {
      loading: {
        invoke: {
          src: "fetchData",
          input: () => ({ n: 1 }),
          onDone: {
            target: "done",
            actions: assign({ result: ({ event }: any) => event.output }),
          },
        },
      },
      done: {},
    },
    actors: { fetchData: async ({ input }: any) => input.n * 2 },
  });
  const { cm, core } = setup(t, machine);

  await open(cm);
  await sleep(20);
  assert.equal(cm.state, "done");
  assert.equal(cm.context.result, 2);
  assert.equal(core.length, 1);
});

test("rejecting invoke takes the onError transition", async (t) => {
  const machine = createMachine({
    initial: "loading",
    context: { err: null as any },
    states: {
      loading: {
        invoke: {
          src: "boom",
          onError: {
            target: "failed",
            actions: assign({ err: ({ event }: any) => event.error }),
          },
        },
      },
      failed: {},
    },
    actors: {
      boom: async () => {
        throw new Error("boom");
      },
    },
  });
  const { cm } = setup(t, machine);

  await open(cm);
  await sleep(20);

  assert.equal(cm.state, "failed");
  assert.ok(cm.context.err instanceof Error);
});

test("rejecting invoke with no onError surfaces on the stream", async (t) => {
  const machine = createMachine({
    initial: "loading",
    context: {},
    states: { loading: { invoke: { src: "boom" } } },
    actors: {
      boom: async () => {
        throw new Error("boom");
      },
    },
  });
  const { cm } = setup(t, machine);

  const errored = new Promise<any>((resolve) => cm.once("error", resolve));
  cm.resume();

  assert.equal((await errored).message, "boom");
});

test("stale invoke dropped when transitioned away", async (t) => {
  let resolveActor: (v: any) => void;
  const machine = createMachine({
    initial: "loading",
    context: { landed: false },
    states: {
      loading: {
        on: { CANCEL: { target: "cancelled" } },
        invoke: {
          src: () =>
            new Promise((r) => {
              resolveActor = r;
            }),
          onDone: {
            target: "done",
            actions: ({ context }) => {
              context.landed = true;
            },
          },
        },
      },
      cancelled: {},
      done: {},
    },
  });
  const { cm, core } = setup(t, machine);

  await open(cm);
  await cm.action("CANCEL" as any);
  assert.equal(core.length, 1);
  resolveActor!("ignored");
  await sleep(20);
  assert.equal(cm.state, "cancelled");
  assert.equal(cm.context.landed, false);
  assert.equal(core.length, 1);
});

test("restore mid-invoke re-fires invoke", async (t) => {
  const machine = createMachine({
    initial: "idle",
    context: { result: 0 as any },
    states: {
      idle: { on: { GO: { target: "loading" } } },
      loading: {
        invoke: {
          src: "work",
          onDone: {
            target: "done",
            actions: assign({ result: ({ event }: any) => event.output }),
          },
        },
      },
      done: {},
    },
    actors: {
      work: async () => {
        await sleep(30);
        return 42;
      },
    },
  });
  const dir = tmpDir();
  const c1 = setup(t, machine, { dir });
  const cm1 = c1.cm;
  cm1.on("error", () => {});
  await cm1.action("GO" as any);
  assert.equal(cm1.state, "loading");
  assert.equal(c1.core.length, 1);
  await cm1.destroy();
  await c1.store.close();

  const c2 = setup(t, machine, { dir });
  const cm2 = c2.cm;
  const landed = new Promise<any>((resolve) => {
    cm2.on("data", (m: any) => {
      if (m.state === "done") resolve(m);
    });
  });
  await open(cm2);
  await landed;
  assert.equal(cm2.state, "done");
  assert.equal(cm2.context.result, 42);
});

test("restore does not re-run entry", async (t) => {
  let entryCount = 0;
  const machine = createMachine({
    initial: "a",
    context: { x: 0 },
    states: {
      a: {
        entry: () => {
          entryCount++;
        },
      },
    },
  });
  const dir = tmpDir();
  const seedStore = new Corestore(dir);
  const seed = seedStore.get({ name: "x", valueEncoding: "json" });
  await seed.ready();
  await seed.append({ state: "a", context: { x: 5 }, tags: undefined });
  await seed.close();
  await seedStore.close();

  const { cm } = setup(t, machine, { dir });

  await open(cm);
  assert.equal(entryCount, 0);
  assert.equal(cm.context.x, 5);
});

test("self-transition: with target runs exit+entry, without target runs neither, both append", async (t) => {
  let exits = 0,
    entries = 0;
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: {
        entry: () => {
          entries++;
        },
        exit: () => {
          exits++;
        },
        on: { WITH: { target: "a" }, WITHOUT: {} },
      },
    },
  });
  const { cm, core } = setup(t, machine);

  await cm.action("WITH" as any);
  assert.equal(exits, 1);
  assert.equal(entries, 2);
  assert.equal(core.length, 1);

  await cm.action("WITHOUT" as any);
  assert.equal(exits, 1);
  assert.equal(entries, 2);
  assert.equal(core.length, 2);
});

test("tags: hasTag, .tags getter, present in pushed message and row", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: { on: { GO: { target: "b" } } },
      b: { tags: ["loaded", "ready"] },
    },
  });
  const { cm, core } = setup(t, machine);

  const pushed: any[] = [];
  cm.on("data", (m: any) => pushed.push(m));
  await cm.action("GO" as any);
  assert.equal(cm.hasTag("loaded"), true);
  assert.equal(cm.hasTag("nope"), false);
  assert.deepEqual(cm.tags, ["loaded", "ready"]);
  assert.deepEqual(pushed[0].tags, ["loaded", "ready"]);
  const row = await core.get(0);
  assert.deepEqual(row.tags, ["loaded", "ready"]);
});

test("getAvailableActions merges state.on and root.on keys only", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: { entry: () => {}, exit: () => {}, on: { LOCAL: { target: "a" } } },
    },
    on: { GLOBAL: { target: "a" } },
  });
  const { cm } = setup(t, machine);

  await open(cm);
  const actions = cm.getAvailableActions().sort();
  assert.deepEqual(actions, ["GLOBAL", "LOCAL"]);
});

test("backward/forward/truncate do not trigger invoke or always", async (t) => {
  let invokeCalls = 0,
    alwaysHits = 0;
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: { on: { GO: { target: "b" } } },
      b: {
        always: {
          target: "c",
          guard: () => {
            alwaysHits++;
            return true;
          },
        },
      },
      c: {
        invoke: {
          src: () => {
            invokeCalls++;
            return Promise.resolve(1);
          },
        },
      },
    },
  });
  const { cm } = setup(t, machine);

  await cm.action("GO" as any);
  assert.equal(cm.state, "c");
  assert.equal(invokeCalls, 1);
  assert.equal(alwaysHits, 1);

  await cm.backward();
  await cm.backward();
  await cm.forward();
  await cm.truncate(1);

  assert.equal(invokeCalls, 1);
  assert.equal(alwaysHits, 1);
});

test("eager pushes current state on open", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { v: 1 },
    states: { a: {} },
  });
  const { cm } = setup(t, machine, { eager: true });

  const pushed: any[] = [];
  cm.on("data", (m: any) => pushed.push(m));
  await open(cm);
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], {
    previousState: null,
    state: "a",
    context: { v: 1 },
    tags: undefined,
  });
});

test("root on fallback fires when state has no matching candidate", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: { a: {}, b: {} },
    on: { RESET: { target: "b" } },
  });
  const { cm } = setup(t, machine);

  await cm.action("RESET" as any);
  assert.equal(cm.state, "b");
});

test("unknown event/guard/action/actor throw", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: {
        on: {
          BADGUARD: { target: "a", guard: "missingGuard" },
          BADACTION: { target: "a", actions: "missingAction" },
          BADACTOR: { target: "b" },
        },
      },
      b: { invoke: { src: "missingActor" } },
    },
  });
  const { cm } = setup(t, machine);

  await assert.rejects(() => cm.action("NOPE" as any), /Invalid action:/);
  await assert.rejects(() => cm.action("BADGUARD" as any), /Unknown guard:/);
  await assert.rejects(() => cm.action("BADACTION" as any), /Unknown action:/);
  await assert.rejects(() => cm.action("BADACTOR" as any), /Unknown actor:/);
});

test("throwing entry action rolls back state, context, and core", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { n: 0 },
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            actions: ({ context }: any) => {
              context.n = 1;
            },
          },
        },
      },
      b: {
        entry: () => {
          throw new Error("boom");
        },
      },
    },
  });
  const { cm, core } = setup(t, machine);

  await assert.rejects(() => cm.action("GO" as any), /boom/);
  assert.equal(cm.state, "a");
  assert.deepEqual(cm.context, { n: 0 });
  assert.equal(core.length, 0);
});

test("internal transition does not invalidate pending invoke", async (t) => {
  let resolveActor: any;
  const machine = createMachine({
    initial: "a",
    context: { poked: 0 },
    states: {
      a: {
        invoke: {
          src: () =>
            new Promise((r) => {
              resolveActor = r;
            }),
          onDone: { target: "b" },
        },
        on: {
          POKE: {
            actions: ({ context }: any) => {
              context.poked++;
            },
          },
        },
      },
      b: {},
    },
  });
  const { cm } = setup(t, machine);

  await open(cm);
  await cm.action("POKE" as any);
  assert.equal(cm.context.poked, 1);
  resolveActor(1);
  await sleep(20);
  assert.equal(cm.state, "b");
});

test("unknown guard on invoke onDone emits error instead of crashing", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: {},
    states: {
      a: {
        invoke: {
          src: () => Promise.resolve(1),
          onDone: { target: "b", guard: "doesNotExist" },
        },
      },
      b: {},
    },
  });
  const { cm } = setup(t, machine);

  const errs: any[] = [];
  cm.on("error", (e: any) => errs.push(e));
  await new Promise<void>((resolve) => {
    cm.once("open", resolve);
    cm.resume();
  });
  await sleep(20);
  assert.equal(errs.length, 1);
  assert.match(String(errs[0]), /Unknown guard: doesNotExist/);
  assert.equal(cm.state, "a");
});

test("unknown actor on target state rolls back instead of committing", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { n: 0 },
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            actions: ({ context }: any) => {
              context.n = 1;
            },
          },
        },
      },
      b: { invoke: { src: "missingActor" } },
    },
  });
  const { cm, core } = setup(t, machine);

  await assert.rejects(
    () => cm.action("GO" as any),
    /Unknown actor: missingActor/,
  );
  assert.equal(cm.state, "a");
  assert.deepEqual(cm.context, { n: 0 });
  assert.equal(core.length, 0);
});

test("async action and resolving invoke do not interleave", async (t) => {
  let resolveActor: any;
  const machine = createMachine({
    initial: "loading",
    context: { log: [] as string[] },
    states: {
      loading: {
        invoke: {
          src: () =>
            new Promise((r) => {
              resolveActor = r;
            }),
          onDone: {
            target: "done",
            actions: ({ context }: any) => {
              context.log.push("invoke");
            },
          },
        },
        on: {
          SLOW: {
            target: "slow",
            actions: async ({ context }: any) => {
              context.log.push("action:start");
              await sleep(30);
              context.log.push("action:end");
            },
          },
        },
      },
      slow: {},
      done: {},
    },
  });
  const { cm, core } = setup(t, machine);

  await open(cm);

  const pending = cm.action("SLOW" as any);
  await sleep(5);
  resolveActor(1);
  await pending;
  await sleep(30);

  assert.deepEqual(cm.context.log, ["action:start", "action:end"]);
  assert.equal(cm.state, "slow");
  assert.equal(core.length, 1);
});

test("assign object form sees pre-assign context for every key", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { a: 1, b: 0 },
    states: {
      a: {
        on: {
          GO: {
            actions: assign({
              a: ({ context }) => context.a + 10,
              b: ({ context }) => context.a,
            }),
          },
        },
      },
    },
  });
  const { cm } = setup(t, machine);

  await cm.action("GO" as any);
  assert.deepEqual(cm.context, { a: 11, b: 1 });
});

test("forward at live head is a no-op, action returns cursor to head", async (t) => {
  const machine = createMachine({
    initial: "a",
    context: { n: 0 },
    states: {
      a: { on: { GO: { target: "b" } } },
      b: { on: { GO: { target: "a" } } },
    },
  });
  const { cm, core } = setup(t, machine);

  await cm.action("GO" as any);
  await cm.action("GO" as any);
  assert.equal(cm.state, "a");
  assert.equal(core.length, 2);

  await cm.forward();
  assert.equal(cm.state, "a");

  await cm.backward();
  assert.equal(cm.state, "b");
  await cm.forward();
  assert.equal(cm.state, "a");

  await cm.backward();
  assert.equal(cm.state, "b");
  await cm.action("GO" as any);
  assert.equal(cm.state, "a");
  await cm.forward();
  assert.equal(cm.state, "a");
});

type Setup = { dir?: string; eager?: boolean };

function setup(t: any, machine: any, opts: Setup = {}) {
  const dir = opts.dir ?? tmpDir();
  const store = new Corestore(dir);
  const core = store.get({ name: "x", valueEncoding: "json" });
  const cm = new Coremachine(core, machine, { eager: opts.eager });

  t.after(async () => {
    cm.destroy();
    await store.close();
  });

  return { cm, core, store, dir };
}

function open(cm: any) {
  return new Promise<void>((resolve, reject) => {
    cm.once("open", resolve);
    cm.once("error", reject);
    cm.resume();
  });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cm-"));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
