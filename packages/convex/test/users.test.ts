/**
 * What a sign-in may write onto a user row, and which row an emailed code
 * reaches. A provider's display name must not replace a name the person
 * typed; an unproven address must not land on the row; an emailed code links
 * only to the one user holding that address confirmed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { AMBIGUOUS_EMAIL_MESSAGE, userCallback } from "../src/auth/users";

type Row = { _id: string; email?: string; name?: string; emailVerificationTime?: number };

function fakeCtx(rows: Row[]) {
  const patches: { id: string; data: Record<string, unknown> }[] = [];
  const inserted: unknown[] = [];
  const db = {
    get: async (id: string) => rows.find((r) => r._id === id) ?? null,
    patch: async (id: string, data: Record<string, unknown>) => {
      patches.push({ id, data });
    },
    insert: async (_t: string, row: unknown) => {
      inserted.push(row);
      return "new-user";
    },
    query: () => ({
      filter: (f: (q: unknown) => unknown) => {
        let wanted: unknown;
        f({ eq: (_: unknown, v: unknown) => ((wanted = v), true), field: (n: string) => n });
        const hits = rows.filter((r) => r.email === wanted);
        return { first: async () => hits[0] ?? null, collect: async () => hits };
      },
    }),
  };
  return { ctx: { db } as never, patches, inserted };
}

const oauth = { id: "google" } as never;
const email = { id: "email" } as never;

test("a returning sign-in keeps the name the person typed", async () => {
  const { ctx, patches } = fakeCtx([{ _id: "u1", name: "Ada" }]);
  await userCallback()(ctx, { existingUserId: "u1" as never, type: "oauth", provider: oauth, profile: { name: "Ada Lovelace (Google)" } } as never);
  assert.equal(patches.some((p) => "name" in p.data), false);
});

test("a returning sign-in fills a missing name", async () => {
  const { ctx, patches } = fakeCtx([{ _id: "u1" }]);
  await userCallback()(ctx, { existingUserId: "u1" as never, type: "oauth", provider: oauth, profile: { name: "Ada" } } as never);
  assert.deepEqual(patches[0]?.data, { name: "Ada" });
});

test("an unverified provider address never lands on a returning row", async () => {
  const { ctx, patches } = fakeCtx([{ _id: "u1" }]);
  await userCallback()(ctx, { existingUserId: "u1" as never, type: "oauth", provider: oauth, profile: { email: "a@example.com" } } as never);
  assert.equal(patches.some((p) => "email" in p.data), false);
});

test("a verified provider address fills a missing one", async () => {
  const { ctx, patches } = fakeCtx([{ _id: "u1" }]);
  await userCallback()(ctx, { existingUserId: "u1" as never, type: "oauth", provider: oauth, profile: { email: "a@example.com", emailVerified: true } } as never);
  assert.equal(patches[0]?.data.email, "a@example.com");
});

test("an emailed code does not reach a row whose address was never confirmed", async () => {
  const { ctx, patches } = fakeCtx([{ _id: "u1", email: "a@example.com" }]);
  const id = await userCallback()(ctx, { existingUserId: null, type: "email", provider: email, profile: { email: "a@example.com" } } as never);
  assert.equal(id, "new-user");
  assert.equal(patches.some((p) => p.id === "u1"), false);
});

test("an emailed code reaches the one row holding the address confirmed", async () => {
  const { ctx } = fakeCtx([{ _id: "u1", email: "a@example.com", emailVerificationTime: 1 }]);
  const id = await userCallback()(ctx, { existingUserId: null, type: "email", provider: email, profile: { email: "a@example.com" } } as never);
  assert.equal(id, "u1");
});

test("two rows holding one confirmed address sign in to neither", async () => {
  const { ctx, inserted } = fakeCtx([
    { _id: "u1", email: "a@example.com", emailVerificationTime: 1 },
    { _id: "u2", email: "a@example.com", emailVerificationTime: 2 },
  ]);
  await assert.rejects(
    () => userCallback()(ctx, { existingUserId: null, type: "email", provider: email, profile: { email: "a@example.com" } } as never),
    new RegExp(AMBIGUOUS_EMAIL_MESSAGE),
  );
  assert.equal(inserted.length, 0);
});
