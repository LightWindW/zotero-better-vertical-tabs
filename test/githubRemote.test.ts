import { assert } from "chai";
import { createCachedLoader } from "../src/modules/remote/githubRemote";

/**
 * createCachedLoader：在途去重 / 成功 TTL 缓存 / 失败冷却与重试。
 * 纯 Node 测试，stub load，不依赖 Zotero。
 */

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("createCachedLoader", function () {
  it("shares one in-flight request for concurrent calls", async function () {
    let calls = 0;
    let release: (value: string) => void = () => {};
    const loader = createCachedLoader<string>({
      load: () => {
        calls++;
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      ttlMs: 60_000,
      cooldownMs: 60_000,
    });

    const first = loader();
    const second = loader();
    assert.strictEqual(calls, 1, "second call must reuse the same promise");

    release("payload");
    assert.strictEqual(await first, "payload");
    assert.strictEqual(await second, "payload");
    assert.strictEqual(calls, 1, "no extra load after the request settles");
  });

  it("caches the value within the TTL", async function () {
    let calls = 0;
    const loader = createCachedLoader<string>({
      load: async () => {
        calls++;
        return "cached";
      },
      ttlMs: 60_000,
      cooldownMs: 60_000,
    });

    assert.strictEqual(await loader(), "cached");
    assert.strictEqual(await loader(), "cached");
    assert.strictEqual(calls, 1, "TTL cache hit skips the load");
  });

  it("reloads after the TTL expires", async function () {
    let calls = 0;
    const loader = createCachedLoader<string>({
      load: async () => {
        calls++;
        return `v${calls}`;
      },
      ttlMs: 10,
      cooldownMs: 60_000,
    });

    assert.strictEqual(await loader(), "v1");
    assert.strictEqual(await loader(), "v1");
    assert.strictEqual(calls, 1);

    await delay(30);
    assert.strictEqual(await loader(), "v2");
    assert.strictEqual(calls, 2);
  });

  it("does not retry while the failure cooldown is active", async function () {
    let calls = 0;
    const loader = createCachedLoader<string>({
      load: async () => {
        calls++;
        throw new Error("network down");
      },
      ttlMs: 60_000,
      cooldownMs: 60_000,
    });

    let firstError: unknown;
    try {
      await loader();
    } catch (error) {
      firstError = error;
    }
    assert.instanceOf(firstError, Error);

    let secondError: unknown;
    try {
      await loader();
    } catch (error) {
      secondError = error;
    }
    assert.instanceOf(secondError, Error);
    assert.strictEqual(calls, 1, "cooldown must suppress a second load");
    assert.match((secondError as Error).message, /cooldown/);
  });

  it("retries successfully after the cooldown elapses", async function () {
    let calls = 0;
    let offline = true;
    const loader = createCachedLoader<string>({
      load: async () => {
        calls++;
        if (offline) throw new Error("offline");
        return "online";
      },
      ttlMs: 60_000,
      cooldownMs: 15,
    });

    await loader().catch(() => undefined);
    await loader().catch(() => undefined);
    assert.strictEqual(calls, 1, "still inside the cooldown window");

    offline = false;
    await delay(40);
    assert.strictEqual(await loader(), "online");
    assert.strictEqual(calls, 2, "one retry once the cooldown has elapsed");
  });
});
