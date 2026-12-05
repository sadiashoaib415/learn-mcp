import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { noteKey } from "../src/notes/store";
import { clientFor, textOf } from "./mcp";
import {
  addMember,
  authorize,
  connectNewUser,
  decodeClaims,
  registerClient,
  removeMember,
  setRole,
  signUp,
  startAuthorize,
  pickCompany,
  type Connection,
} from "./oauth";

/**
 * Who may see what. The cast:
 *
 * - Alice: admin of her own company, Acme (her personal company).
 * - Bob:   admin of a different company.
 * - Carol: a member of Acme (and admin of her own personal company), connected
 *          to Acme, so she is Alice's colleague.
 *
 * Every user connects through the real OAuth flow, and every check goes
 * through /mcp with that user's own token.
 */

type NoteOut = { id: string; title: string; body: string };
type ListOut = { notes: { id: string }[] };
type MembersOut = { members: { name: string; email: string; role: string }[]; nextCursor: string | null };
type ReadResult = { contents: { text?: string }[] };
type ResourceList = { resources: { uri: string }[] };

let alice: Connection;
let bob: Connection;
let carol: Connection;

/** Connects an existing account to a chosen company (the picker appears for 2+). */
async function connectTo(user: { userId: string; cookie: string }, orgId: string): Promise<Connection> {
  const clientId = await registerClient();
  const token = await authorize(clientId, user.cookie, undefined, orgId);
  return { ...user, orgId, token, clientId };
}

beforeAll(async () => {
  alice = await connectNewUser();
  bob = await connectNewUser();

  const carolAccount = await signUp(`carol-${crypto.randomUUID()}@example.com`);
  await addMember(carolAccount.userId, alice.orgId, "member");
  carol = await connectTo(carolAccount, alice.orgId);
});

/** Every way someone other than the owner might reach the owner's note. */
async function expectCannotReach(intruder: Connection, note: NoteOut): Promise<void> {
  const as = clientFor(intruder.token);

  const listed = await as.callOk<ListOut>("list_notes", { limit: 50 });
  expect(listed.notes.map((n) => n.id)).not.toContain(note.id);

  const read = await as.callTool("get_note", { id: note.id });
  expect(read.isError).toBe(true);
  expect(textOf(read)).toContain("No note has the id");
  // The reply must not leak anything about the note.
  expect(textOf(read)).not.toContain(note.title);

  const deleted = await as.callTool("delete_note", { id: note.id });
  expect(deleted.isError).toBe(true);
  expect(textOf(deleted)).toContain("nothing was deleted");

  const uri = `note://${note.id}`;
  const resource = await as.request<ReadResult>("resources/read", { uri }, uri);
  expect(resource.result).toBeUndefined();
  expect(resource.error?.code).toBe(-32602);

  const resources = await as.request<ResourceList>("resources/list", {});
  expect(resources.result?.resources.map((r) => r.uri)).not.toContain(uri);
}

describe("notes are private to one user in one company", () => {
  it("someone in another company can't list, read, delete or attach the note", async () => {
    const note = await clientFor(alice.token).callOk<NoteOut>("create_note", { title: "Acme pricing", body: "Floor price is 40." });
    await expectCannotReach(bob, note);
    // And the owner still has it: the failed delete changed nothing.
    expect(await clientFor(alice.token).callOk<NoteOut>("get_note", { id: note.id })).toMatchObject({ id: note.id });
  });

  it("a colleague in the same company can't reach it either", async () => {
    expect(carol.orgId).toBe(alice.orgId);
    const note = await clientFor(alice.token).callOk<NoteOut>("create_note", { title: "My follow-ups", body: "Call Ali." });
    await expectCannotReach(carol, note);
  });

  it("stores the note under the owner's company and user, and nowhere else", async () => {
    const note = await clientFor(alice.token).callOk<NoteOut>("create_note", { title: "Key check", body: "x" });
    expect(await env.NOTES.get(noteKey(alice, note.id))).not.toBeNull();
    expect(noteKey(alice, note.id)).toBe(`org:${alice.orgId}:user:${alice.userId}:note:${note.id}`);

    const all = await env.NOTES.list({ prefix: "" });
    expect(all.keys.filter((key) => key.name.endsWith(note.id)).map((key) => key.name)).toEqual([noteKey(alice, note.id)]);
  });

  it("ignores a company or user smuggled into the tool arguments", async () => {
    const note = await clientFor(alice.token).callOk<NoteOut>("create_note", {
      title: "Smuggled",
      body: "x",
      orgId: bob.orgId,
      userId: bob.userId,
    });
    expect(await env.NOTES.get(noteKey(alice, note.id))).not.toBeNull();
    expect(await env.NOTES.get(noteKey(bob, note.id))).toBeNull();
  });

  it("gives the same person a separate set of notes in each company", async () => {
    // Carol connects a second time, choosing her personal company this time.
    const row = await env.AUTH_DB.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ? AND "organizationId" != ?')
      .bind(carol.userId, alice.orgId)
      .first<{ organizationId: string }>();
    const personal = row?.organizationId ?? "";
    expect(personal).toBeTruthy();
    const carolAtHome = await connectTo(carol, personal);
    expect(decodeClaims(carolAtHome.token).org_id).toBe(personal);
    expect(decodeClaims(carol.token).org_id).toBe(alice.orgId);

    const workNote = await clientFor(carol.token).callOk<NoteOut>("create_note", { title: "Work", body: "At Acme." });
    const homeList = await clientFor(carolAtHome.token).callOk<ListOut>("list_notes", { limit: 50 });
    expect(homeList.notes.map((n) => n.id)).not.toContain(workNote.id);
  });
});

describe("choosing a company when connecting", () => {
  it("can't connect to a company the user doesn't belong to", async () => {
    const account = await signUp();
    await addMember(account.userId, alice.orgId, "member");
    const picker = await startAuthorize(await registerClient(), account.cookie);
    expect(picker.pathname).toBe("/select-company");

    // Picking Bob's company: the organization plugin refuses to make it
    // active, and the flow sends the user back to the picker, not to consent.
    const next = await pickCompany(picker, account.cookie, bob.orgId);
    expect(next.pathname).toBe("/select-company");
  });
});

describe("list_company_members (admins only)", () => {
  it("shows an admin the members of their own company, and no one else", async () => {
    const { members } = await clientFor(alice.token).callOk<MembersOut>("list_company_members", {});
    const roles = members.map((m) => m.role).sort();
    expect(members.length).toBeGreaterThanOrEqual(2);
    expect(roles).toContain("admin");
    expect(roles).toContain("member");

    const bobsEmail = (await env.AUTH_DB.prepare('SELECT "email" FROM "user" WHERE "id" = ?').bind(bob.userId).first<{ email: string }>())?.email;
    expect(members.map((m) => m.email)).not.toContain(bobsEmail);

    const bobs = await clientFor(bob.token).callOk<MembersOut>("list_company_members", {});
    expect(bobs.members.map((m) => m.email)).toEqual([bobsEmail]);
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await clientFor(carol.token).callTool("list_company_members", {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Forbidden (403)");
    expect(textOf(result)).toContain('"member"');
  });

  it("pages through members with nextCursor", async () => {
    const first = await clientFor(alice.token).callOk<MembersOut>("list_company_members", { limit: 1 });
    expect(first.members).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = await clientFor(alice.token).callOk<MembersOut>("list_company_members", { limit: 1, cursor: first.nextCursor });
    expect(second.members[0]?.email).not.toBe(first.members[0]?.email);
  });
});

describe("authority is checked on every call", () => {
  it("a demoted admin loses the admin tool on the next call, with the same token", async () => {
    const dana = await connectNewUser();
    const as = clientFor(dana.token);
    expect((await as.callTool("list_company_members", {})).isError).not.toBe(true);

    await setRole(dana.userId, dana.orgId, "member");
    const refused = await as.callTool("list_company_members", {});
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Forbidden (403)");

    await setRole(dana.userId, dana.orgId, "admin");
    expect((await as.callTool("list_company_members", {})).isError).not.toBe(true);
  });

  it("someone removed from the company can't use any tool or resource, even with a valid token", async () => {
    const eve = await signUp();
    await addMember(eve.userId, bob.orgId, "member");
    const eveAtBob = await connectTo(eve, bob.orgId);
    const as = clientFor(eveAtBob.token);
    const note = await as.callOk<NoteOut>("create_note", { title: "Before removal", body: "x" });

    await removeMember(eve.userId, bob.orgId);
    for (const [tool, args] of [
      ["list_notes", {}],
      ["get_note", { id: note.id }],
      ["create_note", { title: "After", body: "x" }],
      ["delete_note", { id: note.id }],
    ] as const) {
      const result = await as.callTool(tool, args);
      expect(result.isError, tool).toBe(true);
      expect(textOf(result), tool).toContain("no longer a member");
    }
    const resources = await as.request<ResourceList>("resources/list", {});
    expect(resources.error?.message).toContain("no longer a member");
    // The note is untouched, but out of reach until they are a member again.
    expect(await env.NOTES.get(noteKey(eveAtBob, note.id))).not.toBeNull();
  });
});
