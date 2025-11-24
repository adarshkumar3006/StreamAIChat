import { useCallback, useEffect, useState } from "react";

export type AgentStatus = "disconnected" | "connecting" | "connected";

interface UseAIAgentStatusProps {
  channelId: string | null;
  backendUrl: string;
}

export const useAIAgentStatus = ({
  channelId,
  backendUrl,
}: UseAIAgentStatusProps) => {
  // Start with "disconnected" and determine status via effects
  const [status, setStatus] = useState<AgentStatus>("disconnected");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Check agent status from backend
  const checkStatus = useCallback(async (): Promise<AgentStatus> => {
    if (!channelId) {
      setStatus("disconnected");
      setLoading(false);
      return "disconnected";
    }
    setLoading(true);

    try {
      const response = await fetch(
        `${backendUrl}/agent-status?channel_id=${channelId}`
      );
      let nextStatus: AgentStatus = "disconnected";
      if (response.ok) {
        const data = await response.json();
        nextStatus =
          data.status === "connecting" || data.status === "connected"
            ? data.status
            : "disconnected";
        setStatus(nextStatus);
      } else {
        setStatus("disconnected");
      }
      return nextStatus;
    } catch (err) {
      console.error("Error checking agent status:", err);
      setStatus("disconnected");
      return "disconnected";
    } finally {
      setLoading(false);
    }
  }, [channelId, backendUrl]);

  const refreshStatus = useCallback(async () => checkStatus(), [checkStatus]);

  // Connect AI agent
  const connectAgent = useCallback(async (): Promise<AgentStatus> => {
    if (!channelId || loading) {
      return status;
    }

    setLoading(true);
    setError(null);
    setStatus("connecting"); // Optimistic update

    try {
      const response = await fetch(`${backendUrl}/start-ai-agent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          channel_id: channelId,
          channel_type: "messaging",
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        console.error(
          `[useAIAgentStatus] Failed to start agent for ${channelId}:`,
          errorData.reason
        );
        setError(errorData.reason || "Failed to start AI agent");
        setStatus("disconnected"); // Revert on failure
      }
    } catch (err) {
      console.error(
        `[useAIAgentStatus] Network error starting AI agent for ${channelId}:`,
        err
      );
      setError("Network error starting AI agent");
      setStatus("disconnected"); // Revert on failure
    } finally {
      return checkStatus();
    }
  }, [channelId, backendUrl, loading, checkStatus, status]);

  // Disconnect AI agent
  const disconnectAgent = useCallback(async (): Promise<AgentStatus> => {
    if (!channelId || loading) {
      return status;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch(`${backendUrl}/stop-ai-agent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          channel_id: channelId,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        console.error(
          `[useAIAgentStatus] Failed to stop agent for ${channelId}:`,
          errorData.reason
        );
        setError(errorData.reason || "Failed to stop AI agent");
      } else {
        setStatus("disconnected"); // Optimistic update
      }
    } catch (err) {
      console.error(
        `[useAIAgentStatus] Network error stopping AI agent for ${channelId}:`,
        err
      );
      setError("Network error stopping AI agent");
    } finally {
      return checkStatus();
    }
  }, [channelId, backendUrl, loading, checkStatus, status]);

  // Toggle agent connection
  const toggleAgent = useCallback(async () => {
    if (status === "connected") {
      return disconnectAgent();
    }
    return connectAgent();
  }, [status, connectAgent, disconnectAgent]);

  // Check status when channelId changes
  useEffect(() => {
    checkStatus();
  }, [checkStatus]);
  // Poll status periodically
  useEffect(() => {
    if (channelId) {
      const interval = setInterval(checkStatus, 120000); // Check every 2 minutes
      return () => clearInterval(interval);
    }
  }, [channelId, checkStatus]);

  return {
    status,
    loading,
    error,
    connectAgent,
    disconnectAgent,
    toggleAgent,
    checkStatus: refreshStatus,
    setStatus,
  };
};
