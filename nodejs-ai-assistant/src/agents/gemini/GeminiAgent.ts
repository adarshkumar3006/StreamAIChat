import {
  GoogleGenerativeAI,
  type Content,
  type GenerateContentStreamResult,
  type GenerativeModel,
} from "@google/generative-ai";
import type { Channel, Event, StreamChat } from "stream-chat";
import type { AIAgent } from "../types";
import { GeminiResponseHandler } from "./GeminiResponseHandler";

export class GeminiAgent implements AIAgent {
  private genAI?: GoogleGenerativeAI;
  private model?: GenerativeModel;
  private handlers: GeminiResponseHandler[] = [];
  private lastInteractionTs = Date.now();

  constructor(
    readonly chatClient: StreamChat,
    readonly channel: Channel
  ) {
    this.handleMessage = this.handleMessage.bind(this);
  }

  get user() {
    return this.chatClient.user;
  }

  getLastInteraction = (): number => this.lastInteractionTs;

  init = async () => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required");
    }

    const modelName = process.env.GEMINI_MODEL ?? "gemini-1.5-pro";
    this.genAI = new GoogleGenerativeAI(apiKey);
    this.model = this.genAI.getGenerativeModel({
      model: modelName,
      systemInstruction: this.getSystemInstruction(),
      generationConfig: {
        temperature: 0.7,
      },
    });

    this.chatClient.on("message.new", this.handleMessage);
  };

  dispose = async () => {
    this.chatClient.off("message.new", this.handleMessage);
    await this.chatClient.disconnectUser();

    await Promise.all(this.handlers.map((handler) => handler.dispose()));
    this.handlers = [];
  };

  private handleMessage = async (event: Event) => {
    if (!this.model) {
      console.warn("Gemini model not initialized");
      return;
    }

    if (!event.message || (event.message as any).ai_generated) {
      return;
    }

    const messageText = event.message.text;
    if (!messageText) {
      return;
    }

    this.lastInteractionTs = Date.now();

    const writingTask = (
      (event.message as any).custom as { writingTask?: string }
    )?.writingTask;
    const context = writingTask ? `Writing Task: ${writingTask}` : undefined;
    const instructions = this.getPrompt(context);

    const { message } = await this.channel.sendMessage({
      text: "",
      // custom field used by the UI; cast to satisfy Stream Chat typings
      ai_generated: true,
    } as any);

    await this.channel.sendEvent({
      type: "ai_indicator.update",
      ai_state: "AI_STATE_THINKING",
      cid: message.cid,
      message_id: message.id,
    });

    const controller = new AbortController();

    try {
      const streamResult = await this.generateStream(
        messageText,
        instructions
      );

      const handler = new GeminiResponseHandler({
        streamResult,
        controller,
        chatClient: this.chatClient,
        channel: this.channel,
        message,
        onDispose: () => this.removeHandler(handler),
      });

      this.handlers.push(handler);
      void handler.start();
    } catch (error) {
      console.error("Gemini streaming failed", error);
      await this.channel.sendEvent({
        type: "ai_indicator.update",
        ai_state: "AI_STATE_ERROR",
        cid: message.cid,
        message_id: message.id,
      });
      await this.chatClient.partialUpdateMessage(message.id, {
        set: {
          text: error instanceof Error ? error.message : "Failed to respond",
        },
      });
    }
  };

  private generateStream(
    messageText: string,
    instructions: string
  ): Promise<GenerateContentStreamResult> {
    if (!this.model) {
      throw new Error("Gemini model not initialized");
    }

    return this.model.generateContentStream(
      {
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `${instructions}

User request:
${messageText}`,
              },
            ],
          },
        ],
      }
    );
  }

  private getPrompt(context?: string): string {
    const currentDate = new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    return `You are an expert AI Writing Assistant powered by Google Gemini. Your purpose is to collaborate on any writing task.

Current date: ${currentDate}

Core capabilities:
- Research assistance using the up-to-date data you have been trained on
- Content creation, editing, summarization, and tone adjustments
- Brainstorming and outlining across business, creative, and academic contexts

Response guidelines:
- Be concise but thorough.
- Use markdown formatting where it improves readability.
- Never mention being an AI model unless asked directly.
- If you are unsure about current events or data, clearly state the limitation.

Writing context: ${context ?? "General writing assistance."}

Be proactive about offering next steps, suggestions, or clarifying questions when it helps the user.`;
  }

  private getSystemInstruction(): Content {
    return {
      role: "system",
      parts: [{ text: this.getPrompt() }],
    };
  }

  private removeHandler(handlerToRemove: GeminiResponseHandler) {
    this.handlers = this.handlers.filter(
      (handler) => handler !== handlerToRemove
    );
  }
}

