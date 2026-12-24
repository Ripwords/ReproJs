// apps/dashboard/tests/api/github-sync-fixes.test.ts
//
// Regression tests for a batch of GitHub Issues sync bugs found in review:
//   1. bulk status change never reached GitHub
//   3. skipped comment jobs were left in `syncing` and ended up `failed`
//   4. "Create issue" after an unlink re-linked to the old issue
//   5. `unsuspend` revived integrations an owner had disconnected on purpose
//   6. changing the repo silently re-pointed linked reports
//   7. default assignees were stripped from a new issue on the next sync
//
// HTTP routes run in the dev server; reconcile runs in this process, where
// the mocked GitHub client (`__setClientOverride`) is visible.
import { setup } from "../nuxt-setup"
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createHmac } from "node:crypto"
import { and, eq } from "drizzle-orm"
import type { GitHubInstallationClient } from "@reprojs/integrations-github"
import type { Octokit } from "@octokit/rest"
import { db } from "../../server/db"
import {
  githubIntegrations,
  projectMembers,
  reportAssignees,
  reportComments,
  reportEvents,
  reports,
  reportSyncJobs,
} from "../../server/db/schema"
import { __setClientOverride } from "../../server/lib/github"
import { reconcileReport, type LiveIssue } from "../../server/lib/github-reconcile"
import { _processClaimedJobForTesting } from "../../server/lib/github-sync-runner"
import {
  apiFetch,
  createUser,
  seedGithubApp,
  seedProject,
  signIn,
  truncateDomain,
  truncateGithub,
  truncateGithubApp,
  truncateReports,
  waitForSyncTriggerSettle,
} from "../helpers"

await setup({ server: true, port: 3000, host: "localhost" })
setDefaultTimeout(60000)

const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3000"
const ORIGIN = "http://localhost:4000"
const SECRET = "test-webhook-secret"
const OWNER_EMAIL = "owner-syncfix@example.com"

async function sendWebhook(eventName: string, body: unknown) {
  const raw = JSON.stringify(body)
  return fetch(`${BASE_URL}/api/integrations/github/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": eventName,
      "x-github-delivery": crypto.randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`,
    },
    body: raw,
  })
}

let pkCounter = 0
async function seedConnectedProject(
  ownerId: string,
  integration: Partial<typeof githubIntegrations.$inferInsert> = {},
): Promise<string> {
  pkCounter += 1
  const pid = await seedProject({
    name: `sync-fix-${pkCounter}`,
    publicKey: `rp_pk_SYNCFIX${String(pkCounter).padStart(17, "0")}`,
    allowedOrigins: [ORIGIN],
    createdBy: ownerId,
  })
  await db.insert(projectMembers).values({ projectId: pid, userId: ownerId, role: "owner" })
  await db.insert(githubIntegrations).values({
    projectId: pid,
    installationId: 77,
    repoOwner: "acme",
    repoName: "frontend",
    status: "connected",
    ...integration,
  })
  return pid
}

async function seedReport(
  pid: string,
  values: Partial<typeof reports.$inferInsert> = {},
): Promise<string> {
  const [r] = await db
    .insert(reports)
    .values({
      projectId: pid,
      title: "Checkout button does nothing",
      description: "Clicking pay does nothing",
      context: {
        pageUrl: "http://example.com/checkout",
        userAgent: "UA",
        viewport: { w: 1, h: 1 },
        timestamp: new Date().toISOString(),
      },
      ...values,
    })
    .returning()
  if (!r) throw new Error("seed failed")
  return r.id
}

function linkedTo(n: number): Partial<typeof reports.$inferInsert> {
  return {
    githubIssueNumber: n,
    githubIssueNodeId: `NODE_${n}`,
    githubIssueUrl: `https://github.com/acme/frontend/issues/${n}`,
    githubLinkKind: "created",
  }
}

interface FakeGithub {
  client: GitHubInstallationClient
  /** Bodies of the issues "on GitHub", keyed by issue number. */
  issues: Map<number, { body: string; assignees: string[] }>
  created: Array<{ title: string; assignees: string[] }>
  removedAssignees: string[][]
  addedAssignees: string[][]
}

/**
 * A small stateful stand-in for a GitHub repo: createIssue stores the issue
 * body, and findIssueByMarker searches the stored bodies the way GitHub's
 * search does (lowest issue number first), so a marker left in an old issue
 * is found again exactly like in production.
 */
function makeFakeGithub(firstIssueNumber: number): FakeGithub {
  const issues = new Map<number, { body: string; assignees: string[] }>()
  const created: FakeGithub["created"] = []
  const removedAssignees: string[][] = []
  const addedAssignees: string[][] = []
  let next = firstIssueNumber

  const octokit = {
    rest: {
      issues: {
        setLabels: async () => ({ data: [] }),
        update: async () => ({ data: {} }),
        addAssignees: async (args: { assignees?: string[] }) => {
          addedAssignees.push(args.assignees ?? [])
          return { data: { assignees: (args.assignees ?? []).map((login) => ({ login })) } }
        },
        removeAssignees: async (args: { assignees?: string[] }) => {
          removedAssignees.push(args.assignees ?? [])
          return { data: { assignees: [] } }
        },
        checkUserCanBeAssigned: async () => ({ status: 204 }),
      },
    },
  } as unknown as Octokit

  const client = {
    createIssue: async (input: { title: string; body: string; assignees?: string[] }) => {
      const number = next
      next += 1
      issues.set(number, { body: input.body, assignees: input.assignees ?? [] })
      created.push({ title: input.title, assignees: input.assignees ?? [] })
      return {
        number,
        nodeId: `NODE_${number}`,
        url: `https://github.com/acme/frontend/issues/${number}`,
      }
    },
    findIssueByMarker: async (input: { marker: string }) => {
      const hit = [...issues.entries()]
        .toSorted(([a], [b]) => a - b)
        .find(([, issue]) => issue.body.includes(input.marker))
      if (!hit) return null
      const [number] = hit
      return {
        number,
        nodeId: `NODE_${number}`,
        url: `https://github.com/acme/frontend/issues/${number}`,
      }
    },
    getIssue: async () => ({ state: "open" as const, labels: [] }),
    closeIssue: async () => {},
    reopenIssue: async () => {},
    updateIssueLabels: async () => {},
    listInstallationRepositories: async () => [],
    getRichIssue: async (input: { number: number }): Promise<LiveIssue> => ({
      title: "Checkout button does nothing",
      state: "open",
      stateReason: null,
      labels: ["priority:normal"],
      assigneeLogins: issues.get(input.number)?.assignees ?? [],
      milestoneNumber: null,
    }),
    getRawOctokit: () => octokit,
  } as unknown as GitHubInstallationClient

  return { client, issues, created, removedAssignees, addedAssignees }
}

async function loadReport(reportId: string) {
  const [r] = await db.select().from(reports).where(eq(reports.id, reportId))
  if (!r) throw new Error("report missing")
  return r
}

beforeAll(async () => {
  process.env.ATTACHMENT_URL_SECRET = process.env.ATTACHMENT_URL_SECRET ?? "test-attachment-secret"
  await truncateGithubApp()
  await seedGithubApp()
})

afterEach(async () => {
  __setClientOverride(null)
  await truncateGithub()
  await truncateReports()
  await truncateDomain()
})

describe("bulk update → GitHub sync", () => {
  test("a status-only bulk update queues a sync for changed, linked reports only", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId, { pushOnEdit: true })
    const changedLinked = await seedReport(pid, { status: "open", ...linkedTo(42) })
    const unchangedLinked = await seedReport(pid, { status: "resolved", ...linkedTo(43) })
    const changedUnlinked = await seedReport(pid, { status: "open" })
    const cookie = await signIn(OWNER_EMAIL)

    // The same id twice used to fail the "all ids found" check with a 400.
    const res = await apiFetch<{ updated: string[] }>(`/api/projects/${pid}/reports/bulk-update`, {
      method: "POST",
      headers: { cookie },
      body: {
        reportIds: [changedLinked, unchangedLinked, changedUnlinked, changedLinked],
        status: "resolved",
      },
    })
    expect(res.status).toBe(200)
    expect([...res.body.updated].toSorted()).toEqual([changedLinked, changedUnlinked].toSorted())

    // The dev server's own worker cannot reach GitHub with the test App
    // credentials, so the job stays in the table for us to see.
    await waitForSyncTriggerSettle()
    const jobs = await db.select().from(reportSyncJobs)
    expect(jobs.map((j) => j.reportId)).toEqual([changedLinked])
    expect(jobs[0]?.signature).toBe("reconcile")

    // A reconcile job on an unlinked report would have created an issue.
    expect((await loadReport(changedUnlinked)).githubIssueNumber).toBeNull()
    expect((await loadReport(changedUnlinked)).status).toBe("resolved")

    // One status event per changed report, none for the repeated id.
    const events = await db
      .select()
      .from(reportEvents)
      .where(and(eq(reportEvents.projectId, pid), eq(reportEvents.kind, "status_changed")))
    expect(events.map((e) => e.reportId).toSorted()).toEqual(
      [changedLinked, changedUnlinked].toSorted(),
    )
  })

  test("push-on-edit off: a bulk status change queues nothing", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId, { pushOnEdit: false })
    const linked = await seedReport(pid, { status: "open", ...linkedTo(42) })
    const cookie = await signIn(OWNER_EMAIL)

    const res = await apiFetch(`/api/projects/${pid}/reports/bulk-update`, {
      method: "POST",
      headers: { cookie },
      body: { reportIds: [linked], status: "closed" },
    })
    expect(res.status).toBe(200)
    await waitForSyncTriggerSettle()
    expect(await db.select().from(reportSyncJobs)).toHaveLength(0)
  })
})

describe("skipped comment jobs", () => {
  test("comment jobs on a disconnected integration are removed, not left in `syncing`", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId, { status: "disconnected" })
    const reportId = await seedReport(pid, linkedTo(42))
    const [comment] = await db
      .insert(reportComments)
      .values({ reportId, userId: ownerId, body: "any update?", source: "dashboard" })
      .returning()
    if (!comment) throw new Error("seed failed")

    // Exactly what the runner holds after claiming: two rows in `syncing`.
    const claimed = await db
      .insert(reportSyncJobs)
      .values([
        {
          reportId,
          signature: `comment_upsert:${comment.id}`,
          state: "syncing",
          payload: { kind: "comment_upsert", commentId: comment.id },
        },
        {
          reportId,
          signature: `comment_delete:${comment.id}`,
          state: "syncing",
          payload: { kind: "comment_delete", commentId: comment.id, githubCommentId: 9001 },
        },
      ])
      .returning()
    expect(claimed).toHaveLength(2)

    for (const job of claimed) {
      // eslint-disable-next-line no-await-in-loop -- two jobs, order irrelevant
      await _processClaimedJobForTesting(job)
    }

    // Before the fix both rows stayed `syncing`, were swept as "worker
    // crashed" and ended `failed` about 40 minutes later.
    expect(await db.select().from(reportSyncJobs)).toHaveLength(0)
  })
})

describe("create issue after unlink", () => {
  test("unlink then create opens a new issue instead of re-linking the old one", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId)
    const reportId = await seedReport(pid)
    const cookie = await signIn(OWNER_EMAIL)
    const gh = makeFakeGithub(5)
    __setClientOverride(() => gh.client)

    // 1. First "Create issue": issue #5 is opened and carries the marker.
    await reconcileReport(reportId)
    expect((await loadReport(reportId)).githubIssueNumber).toBe(5)
    expect(gh.issues.get(5)?.body).toContain(`repro:report:${reportId}`)

    // 2. A manager unlinks the report.
    const unlink = await apiFetch(`/api/projects/${pid}/reports/${reportId}/github-unlink`, {
      method: "POST",
      headers: { cookie },
    })
    expect(unlink.status).toBe(200)
    expect((await loadReport(reportId)).githubIssueNumber).toBeNull()

    // 3. "Create issue" again. Issue #5 still matches the marker search, but
    //    it was unlinked on purpose, so a fresh issue must be opened.
    await reconcileReport(reportId)
    const after = await loadReport(reportId)
    expect(gh.created).toHaveLength(2)
    expect(after.githubIssueNumber).toBe(6)
    expect(after.githubIssueUrl).toBe("https://github.com/acme/frontend/issues/6")
    expect(after.githubLinkKind).toBe("created")
  })

  test("a half-created issue (never unlinked) is still adopted by its marker", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId, { defaultAssignees: ["alice"] })
    const reportId = await seedReport(pid)
    const gh = makeFakeGithub(8)
    // A previous attempt opened #7 on GitHub and crashed before saving the link.
    gh.issues.set(7, { body: `old body\n\n<!-- repro:report:${reportId} -->`, assignees: [] })
    __setClientOverride(() => gh.client)

    await reconcileReport(reportId)

    expect(gh.created).toHaveLength(0)
    expect((await loadReport(reportId)).githubIssueNumber).toBe(7)
    // Default assignees belong to issues WE open. An adopted issue keeps
    // whatever it has; seeding here would push "alice" onto it later.
    expect(
      await db.select().from(reportAssignees).where(eq(reportAssignees.reportId, reportId)),
    ).toHaveLength(0)
  })
})

describe("default assignees on a new issue", () => {
  test("survive the next reconcile even when the `assigned` webhook never arrives", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId, { defaultAssignees: ["alice", "bob"] })
    const reportId = await seedReport(pid)
    const gh = makeFakeGithub(42)
    __setClientOverride(() => gh.client)

    // Create: GitHub gets the default assignees…
    await reconcileReport(reportId)
    expect(gh.created[0]?.assignees).toEqual(["alice", "bob"])
    // …and so does the report, in the same step.
    const rows = await db
      .select({ login: reportAssignees.githubLogin })
      .from(reportAssignees)
      .where(eq(reportAssignees.reportId, reportId))
    expect(rows.map((r) => r.login).toSorted()).toEqual(["alice", "bob"])

    // No webhook is delivered. A later edit triggers a second reconcile,
    // which compares the issue's assignees with the report's. Before the fix
    // the report had none, so both people were removed from the issue.
    await reconcileReport(reportId)
    expect(gh.removedAssignees).toEqual([])
    expect(gh.addedAssignees).toEqual([])
  })
})

describe("installation suspend / unsuspend", () => {
  test("unsuspend restores only what the suspension switched off", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const active = await seedConnectedProject(ownerId)
    const disconnectedBefore = await seedConnectedProject(ownerId)
    const disconnectedDuring = await seedConnectedProject(ownerId)
    const cookie = await signIn(OWNER_EMAIL)

    const disconnect = (pid: string) =>
      apiFetch(`/api/projects/${pid}/integrations/github/disconnect`, {
        method: "POST",
        headers: { cookie },
      })
    const statuses = async () => {
      const rows = await db
        .select({ projectId: githubIntegrations.projectId, status: githubIntegrations.status })
        .from(githubIntegrations)
      return new Map(rows.map((r) => [r.projectId, r.status]))
    }

    // An owner switches one project off before anything happens on GitHub.
    expect((await disconnect(disconnectedBefore)).status).toBe(200)

    const suspended = await sendWebhook("installation", {
      action: "suspend",
      installation: { id: 77 },
    })
    expect(suspended.status).toBe(202)
    expect([...(await statuses()).values()]).toEqual([
      "disconnected",
      "disconnected",
      "disconnected",
    ])

    // Another owner switches theirs off while the installation is suspended.
    expect((await disconnect(disconnectedDuring)).status).toBe(200)

    const restored = await sendWebhook("installation", {
      action: "unsuspend",
      installation: { id: 77 },
    })
    expect(restored.status).toBe(202)

    const after = await statuses()
    expect(after.get(active)).toBe("connected")
    expect(after.get(disconnectedBefore)).toBe("disconnected")
    expect(after.get(disconnectedDuring)).toBe("disconnected")
  })
})

describe("changing the repository", () => {
  test("is refused while reports are linked, allowed once they are unlinked", async () => {
    const ownerId = await createUser(OWNER_EMAIL, "admin")
    const pid = await seedConnectedProject(ownerId)
    const reportId = await seedReport(pid, linkedTo(42))
    const cookie = await signIn(OWNER_EMAIL)
    const patch = (body: Record<string, unknown>) =>
      apiFetch<{ statusMessage?: string; message?: string }>(
        `/api/projects/${pid}/integrations/github`,
        { method: "PATCH", headers: { cookie }, body },
      )
    const repo = async () => {
      const [row] = await db
        .select()
        .from(githubIntegrations)
        .where(eq(githubIntegrations.projectId, pid))
      return row
    }

    // Report → acme/frontend#42. Switching to acme/backend would make it
    // mean acme/backend#42, an unrelated issue the next sync would overwrite.
    const refused = await patch({ repoOwner: "acme", repoName: "backend" })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.body)).toContain("acme/frontend")
    expect((await repo())?.repoName).toBe("frontend")

    // The settings form always re-sends the current repo with other fields;
    // that is not a repo change and must keep working.
    const sameRepo = await patch({
      repoOwner: "acme",
      repoName: "frontend",
      defaultLabels: ["feedback"],
    })
    expect(sameRepo.status).toBe(200)
    expect((await repo())?.defaultLabels).toEqual(["feedback"])

    const unlink = await apiFetch(`/api/projects/${pid}/reports/${reportId}/github-unlink`, {
      method: "POST",
      headers: { cookie },
    })
    expect(unlink.status).toBe(200)

    const allowed = await patch({ repoOwner: "acme", repoName: "backend" })
    expect(allowed.status).toBe(200)
    expect((await repo())?.repoName).toBe("backend")
  })
})
