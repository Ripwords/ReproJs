// apps/dashboard/tests/api/github-issue-images.test.ts
// End to end: a report sent the way the current widget sends it (no
// "screenshot" part; pictures arrive as gallery media and uploaded files)
// must still show its pictures in the GitHub issue, and the signed links in
// that issue must serve only those pictures.
import { setup } from "../nuxt-setup"
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { eq } from "drizzle-orm"
import type { GitHubInstallationClient } from "@reprojs/integrations-github"
import { __setClientOverride } from "../../server/lib/github"
import { reconcileReport } from "../../server/lib/github-reconcile"
import { db } from "../../server/db"
import { githubIntegrations, projects, reportAttachments } from "../../server/db/schema"
import {
  createUser,
  makePngBlob,
  seedGithubApp,
  seedProject,
  truncateDomain,
  truncateGithub,
  truncateGithubApp,
  truncateReports,
} from "../helpers"

await setup({ server: true, port: 3000, host: "localhost" })
setDefaultTimeout(60000)

const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3000"
const PK = "rp_pk_GHIMAGES1234567890abcd00"
const ORIGIN = "http://localhost:4000"
const ARTIFACT = new URL("../../test-results/github-issue-images.json", import.meta.url).pathname

const PNG = new Uint8Array(await makePngBlob().arrayBuffer())

async function postWidgetReport(): Promise<string> {
  const form = new FormData()
  form.append(
    "report",
    new Blob(
      [
        JSON.stringify({
          projectKey: PK,
          title: "Totals are wrong",
          description: "See pictures",
          context: {
            source: "web",
            pageUrl: "http://localhost:4000/app",
            userAgent: "Mozilla/5.0 Test",
            viewport: { w: 1440, h: 900 },
            timestamp: new Date().toISOString(),
          },
          _dwellMs: 5000,
          _hp: "",
        }),
      ],
      { type: "application/json" },
    ),
  )
  // Gallery: one picture and one recording.
  form.append("media[0]", new File([PNG], "shot.png", { type: "image/png" }))
  form.append(
    "media[1]",
    new File([new Uint8Array([26, 69, 223, 163])], "clip.webm", { type: "video/webm" }),
  )
  form.append(
    "mediaMeta",
    new Blob(
      [
        JSON.stringify([
          { kind: "image", mime: "image/png" },
          { kind: "video", mime: "video/webm", durationMs: 1000 },
        ]),
      ],
      { type: "application/json" },
    ),
  )
  // Uploads: one picture with a hostile file name, one text file.
  form.append(
    "attachment[0]",
    new File([PNG], "a](https://evil.test)![x.png", { type: "image/png" }),
  )
  form.append("attachment[1]", new File(["secret notes"], "notes.txt", { type: "text/plain" }))

  const res = await fetch(`${BASE_URL}/api/intake/reports`, {
    method: "POST",
    headers: { Origin: ORIGIN },
    body: form,
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { id: string }).id
}

function imageUrls(body: string): string[] {
  return [...body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1] ?? "")
}

describe("github issue body — pictures from gallery media and uploads", () => {
  beforeAll(async () => {
    await truncateGithubApp()
    await seedGithubApp()
  })

  afterEach(async () => {
    __setClientOverride(null)
    await truncateGithub()
    await truncateReports()
    await truncateDomain()
  })

  test("pictures are embedded with links that serve only those pictures", async () => {
    const owner = await createUser("owner-images@example.com", "admin")
    const pid = await seedProject({
      name: "images",
      publicKey: PK,
      allowedOrigins: [ORIGIN],
      createdBy: owner,
    })
    const reportId = await postWidgetReport()
    await db.insert(githubIntegrations).values({
      projectId: pid,
      installationId: 42,
      repoOwner: "acme",
      repoName: "frontend",
      status: "connected",
    })

    const created: Array<{ body: string }> = []
    const client: GitHubInstallationClient = {
      createIssue: async (input) => {
        created.push({ body: input.body })
        return { number: 42, nodeId: "NODE_42", url: "https://github.com/acme/frontend/issues/42" }
      },
      getIssue: async () => ({ state: "open", labels: [] }),
      closeIssue: async () => {},
      reopenIssue: async () => {},
      updateIssueLabels: async () => {},
      listInstallationRepositories: async () => [],
      findIssueByMarker: async () => null,
    }
    __setClientOverride(() => client)
    await reconcileReport(reportId)

    expect(created.length).toBe(1)
    const body = created[0]?.body ?? ""
    const urls = imageUrls(body)

    // Both pictures, nothing else. The hostile file name must not have
    // added a third image or a link to another site.
    expect(urls.length).toBe(2)
    expect(body).not.toContain("https://evil.test")
    // The video and the text file are counted, not embedded.
    expect(body).toContain("2 more attachments")

    const rows = await db
      .select({ id: reportAttachments.id, kind: reportAttachments.kind })
      .from(reportAttachments)
      .where(eq(reportAttachments.reportId, reportId))
    const idOf = (kind: string, n = 0) => rows.filter((r) => r.kind === kind)[n]?.id ?? ""

    const fetched: Array<{ url: string; status: number; type: string | null; bytes: number }> = []
    for (const url of urls) {
      // No cookie: this is how GitHub's image proxy asks for it.
      const res = await fetch(url)
      const bytes = new Uint8Array(await res.arrayBuffer())
      fetched.push({
        url: url.replace(/token=[0-9a-f]+/, "token=…"),
        status: res.status,
        type: res.headers.get("content-type"),
        bytes: bytes.length,
      })
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toBe("image/png")
      expect(res.headers.get("cache-control")).toContain("public")
      expect(bytes).toEqual(PNG)
    }

    // A picture's link must not open any other attachment of the report.
    const good = new URL(urls[0] ?? "")
    const goodId = good.searchParams.get("id") ?? ""
    const others = rows.filter((r) => r.id !== goodId)
    expect(others.length).toBe(3)
    const denied: Array<{ kind: string; status: number }> = []
    for (const other of others) {
      const swapped = new URL(good)
      swapped.searchParams.set("id", other.id)
      const res = await fetch(swapped)
      denied.push({ kind: other.kind, status: res.status })
      expect(res.status).toBe(401)
    }

    // Nor may it be replayed as a kind link (the old screenshot form).
    const asKind = new URL(good)
    asKind.searchParams.delete("id")
    asKind.searchParams.set("kind", "media")
    expect((await fetch(asKind)).status).toBe(401)

    // No token, no cookie: nothing.
    const bare = new URL(good)
    bare.searchParams.delete("token")
    bare.searchParams.delete("expires")
    expect((await fetch(bare)).status).toBe(401)

    // Deleting the project kills the links that are already out on GitHub.
    await db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, pid))
    const afterDelete = (await fetch(good)).status
    expect(afterDelete).toBe(404)
    denied.push({ kind: "any (project deleted)", status: afterDelete })

    expect(idOf("media")).not.toBe("")
    await mkdir(new URL("../../test-results/", import.meta.url).pathname, { recursive: true })
    await Bun.write(
      ARTIFACT,
      JSON.stringify(
        {
          ranAt: new Date().toISOString(),
          issueBody: body.replace(/token=[0-9a-f]+/g, "token=…"),
          fetched,
          denied,
        },
        null,
        2,
      ),
    )
  })
})
