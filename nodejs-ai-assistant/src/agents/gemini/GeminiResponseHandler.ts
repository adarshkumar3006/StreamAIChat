import type {
  Channel,
  Event,
  MessageResponse,
  StreamChat,
} from "stream-chat";
import type { GenerateContentStreamResult } from "@google/generative-ai";

interface GeminiResponseHandlerParams {
  streamResult: GenerateContentStreamResult;
  controller: AbortController;
  chatClient: StreamChat;
  channel: Channel;
  message: MessageResponse;
  onDispose: () => void;
}

export class GeminiResponseHandler {
  private messageText = "";
  private isDone = false;
  private hasStartedStreaming = false;
  private lastUpdateTime = 0;

  constructor(private readonly params: GeminiResponseHandlerParams) {
    this.handleStopGenerating = this.handleStopGenerating.bind(this);
    this.params.chatClient.on(
      "ai_indicator.stop",
      this.handleStopGenerating
    );
  }

  async start() {
    const { channel, chatClient, message, streamResult } = this.params;
    const { cid, id } = message;

    try {
      for await (const chunk of streamResult.stream) {
        const chunkText = chunk.text();
        if (!chunkText) {
          continue;
        }

        if (!this.hasStartedStreaming) {
          this.hasStartedStreaming = true;
          await channel.sendEvent({
            type: "ai_indicator.update",
            ai_state: "AI_STATE_GENERATING",
            cid,
            message_id: id,
          });
        }

        this.messageText += chunkText;
        const now = Date.now();
        if (now - this.lastUpdateTime > 750) {
          await chatClient.partialUpdateMessage(id, {
            set: { text: this.messageText },
          });
          this.lastUpdateTime = now;
        }
      }

      const response = await streamResult.response;
      const finalText = response.text() || this.messageText || " ";

      await chatClient.partialUpdateMessage(id, {
        set: { text: finalText },
      });
      await channel.sendEvent({
        type: "ai_indicator.clear",
        cid,
        message_id: id,
      });
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        await this.handleError(error as Error);
      }
    } finally {
      await this.dispose();
    }
  }

  async dispose() {
    if (this.isDone) {
      return;
    }
    this.isDone = true;
    this.params.chatClient.off(
      "ai_indicator.stop",
      this.handleStopGenerating
    );
    this.params.onDispose();
  }

  private async handleStopGenerating(event: Event) {
    if (this.isDone || event.message_id !== this.params.message.id) {
      return;
    }

    this.params.controller.abort();
    await this.params.channel.sendEvent({
      type: "ai_indicator.clear",
      cid: this.params.message.cid,
      message_id: this.params.message.id,
    });
    await this.dispose();
  }

  private async handleError(error: Error) {
    await this.params.channel.sendEvent({
      type: "ai_indicator.update",
      ai_state: "AI_STATE_ERROR",
      cid: this.params.message.cid,
      message_id: this.params.message.id,
    });
    await this.params.chatClient.partialUpdateMessage(
      this.params.message.id,
      {
        set: {
          text: error.message ?? "Error generating the message",
        },
      }
    );
  }
}

