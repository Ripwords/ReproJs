// Short verb phrase for each report event kind, used by the activity feeds
// on the project overview and the admin overview. Kinds are written by the
// server (report_events.kind); an unknown kind falls back to plain words.
const EVENT_LABEL: Record<string, string> = {
  status_changed: "changed status",
  priority_changed: "changed priority",
  assignee_changed: "reassigned",
  assignee_added: "added an assignee",
  assignee_removed: "removed an assignee",
  milestone_changed: "changed milestone",
  tag_added: "added a label",
  tag_removed: "removed a label",
  comment_added: "commented",
  comment_edited: "edited a comment",
  comment_deleted: "deleted a comment",
  github_linked: "linked a GitHub issue",
  github_unlinked: "unlinked GitHub issue",
  github_labels_updated: "updated GitHub labels",
}

export function eventLabel(kind: string): string {
  return EVENT_LABEL[kind] ?? kind.replaceAll("_", " ")
}
