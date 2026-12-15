export interface WorkspaceAgentInfo {
  readonly id: string;
  readonly workspaceId?: string;
  readonly provider: string;
  readonly title: string | null;
  readonly status: "initializing" | "idle" | "running" | "error" | "closed";
  readonly updatedAt: string;
  readonly pendingPermissions: readonly unknown[];
  readonly archivedAt?: string | null;
  readonly providerUnavailable?: boolean;
}

export interface SyncRecipient extends WorkspaceAgentInfo {
  readonly ready: boolean;
}

interface AgentHandle {
  refresh(): Promise<{ agent: WorkspaceAgentInfo } | null>;
  send(
    text: string,
    options: { activeTurnBehavior: "steer"; images?: { data: string; mimeType: string }[] },
  ): Promise<void>;
}

export interface SyncAgentsApi {
  ref(agentId: string): AgentHandle;
}

export type SyncSendOutcome =
  | { status: "sent" }
  | { status: "busy"; label: string }
  | { status: "missing" };

function isReady(agent: WorkspaceAgentInfo): boolean {
  const settled = agent.status === "idle" || agent.status === "error" || agent.status === "closed";
  return settled && agent.pendingPermissions.length === 0 && !agent.providerUnavailable;
}

export function agentStatusLabel(agent: WorkspaceAgentInfo): string {
  if (agent.pendingPermissions.length > 0) return "Waiting for permission";
  if (agent.providerUnavailable) return "Unavailable";
  switch (agent.status) {
    case "idle":
      return "Idle";
    case "error":
      return "Last turn failed";
    case "running":
      return "Busy";
    case "initializing":
      return "Starting";
    case "closed":
      return "Inactive";
  }
}

export function workspaceRecipients(agents: readonly WorkspaceAgentInfo[], workspaceId: string): SyncRecipient[] {
  return agents
    .filter((a) => a.workspaceId === workspaceId && !a.archivedAt)
    .map((a) => ({ ...a, ready: isReady(a) }))
    .sort((a, b) => Number(b.ready) - Number(a.ready) || b.updatedAt.localeCompare(a.updatedAt));
}

export function pickDefaultRecipient(recipients: readonly SyncRecipient[]): SyncRecipient | undefined {
  return recipients.find((a) => a.ready && a.status === "idle") ?? recipients.find((a) => a.ready);
}

export async function sendEditsToAgent(
  agents: SyncAgentsApi,
  agentId: string,
  text: string,
  imageBase64OrList?: string | string[],
): Promise<SyncSendOutcome> {
  const handle = agents.ref(agentId);
  const current = (await handle.refresh())?.agent;
  if (!current || current.archivedAt) return { status: "missing" };
  if (!isReady(current)) return { status: "busy", label: agentStatusLabel(current) };
  const imgs = Array.isArray(imageBase64OrList)
    ? imageBase64OrList.filter(Boolean).slice(0, 4).map((data) => ({ data, mimeType: "image/png" }))
    : imageBase64OrList
      ? [{ data: imageBase64OrList, mimeType: "image/png" }]
      : [];
  await handle.send(text, {
    activeTurnBehavior: "steer",
    ...(imgs.length > 0 ? { images: imgs } : {}),
  });
  return { status: "sent" };
}
