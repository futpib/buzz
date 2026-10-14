import type { NostrEvent } from "@/server/types";

export async function returnToLogin(): Promise<void> {
  await fetch("/api/auth/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => undefined);
  window.location.assign(
    `/login?next=${encodeURIComponent(location.pathname + location.search)}`,
  );
}

export async function publishAction(
  event: NostrEvent,
  channelId: string,
): Promise<void> {
  const response = await fetch("/api/message-actions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, channelId }),
  });
  if (response.status === 401) {
    await returnToLogin();
    throw new Error("Login required");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error || "Message action failed");
  }
}
