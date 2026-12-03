import { z } from 'zod';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  attachedFileSchema,
} from './attachment-contracts';

export const chatChannels = {
  sendMessage: 'chat:send-message',
  cancelRun: 'chat:cancel-run',
  decideToolApproval: 'chat:decide-tool-approval',
  event: 'chat:event',
} as const;

export const chatModeSchema = z.union([z.literal('quick-assist'), z.literal('agent')]);
export const toolPermissionModeSchema = z.enum([
  'ask',
  'allow-conversation',
  'read-only',
]);

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(200_000),
  attachments: z.array(attachedFileSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
}).superRefine(({ content, attachments }, context) => {
  if (!content.trim() && !attachments?.length) {
    context.addIssue({
      code: 'custom',
      message: 'A message must include text or at least one attachment.',
    });
  }
});

const conversationIdSchema = z.string().min(1).max(128);

export const sendMessageInputSchema = z
  .object({
    mode: chatModeSchema,
    runId: z.string().uuid(),
    conversationId: conversationIdSchema,
    assistantMessageId: z.string().uuid(),
    providerId: z.string().uuid(),
    internetEnabled: z.boolean(),
    toolPermissionMode: toolPermissionModeSchema.default('ask'),
    messages: z.array(messageSchema).min(1).max(100),
  })
  .superRefine(({ messages }, context) => {
    const totalCharacters = messages.reduce(
      (total, message) =>
        total +
        message.content.length +
        (message.attachments ?? []).reduce(
          (attachmentTotal, attachment) =>
            attachmentTotal + attachment.name.length + attachment.content.length,
          0,
        ),
      0,
    );
    if (totalCharacters > 1_000_000) {
      context.addIssue({
        code: 'custom',
        message: 'Conversation context exceeds the maximum size.',
        path: ['messages'],
      });
    }
  });

export const cancelRunInputSchema = z.object({
  runId: z.string().uuid(),
});

export const toolApprovalDecisionSchema = z.object({
  runId: z.string().uuid(),
  approvalId: z.string().min(1).max(256),
  decision: z.enum(['approved', 'denied']),
});

const eventBaseSchema = z.object({
  runId: z.string().uuid(),
  conversationId: conversationIdSchema,
  assistantMessageId: z.string().uuid(),
});

export const agentStageSchema = z.enum(['planning', 'executing', 'summarizing']);

export const toolActivitySchema = z.object({
  toolCallId: z.string().min(1).max(256),
  toolName: z.string().min(1).max(128),
  status: z.enum(['running', 'awaiting-approval', 'complete', 'error']),
  input: z.string().max(50_000),
  output: z.string().max(50_000).optional(),
  error: z.string().max(2_000).optional(),
});

export const modelInfoSchema = z.object({
  model: z.string().min(1).max(160),
  routedVia: z.string().max(256).optional(),
});

export const agentEventSchema = z.discriminatedUnion('type', [
  eventBaseSchema.extend({ type: z.literal('message-started') }),
  eventBaseSchema.extend({
    type: z.literal('text-delta'),
    delta: z.string().max(20_000),
  }),
  eventBaseSchema.extend({
    type: z.literal('model-info'),
    modelInfo: modelInfoSchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('agent-stage'),
    stage: agentStageSchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('agent-plan'),
    plan: z.string().max(100_000),
  }),
  eventBaseSchema.extend({
    type: z.literal('tool-activity'),
    activity: toolActivitySchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('tool-approval-requested'),
    approvalId: z.string().min(1).max(256),
    toolName: z.string().min(1).max(128),
    details: z.string().min(1).max(48_000),
  }),
  eventBaseSchema.extend({ type: z.literal('message-completed') }),
  eventBaseSchema.extend({
    type: z.literal('error'),
    message: z.string().max(500),
  }),
  eventBaseSchema.extend({ type: z.literal('generation-cancelled') }),
]);

export const acceptedChatRunSchema = z.object({
  accepted: z.literal(true),
});

export const cancelledChatRunSchema = z.object({
  cancelled: z.boolean(),
});

export type SendMessageInput = z.infer<typeof sendMessageInputSchema>;
export type ChatMode = z.infer<typeof chatModeSchema>;
export type ToolPermissionMode = z.infer<typeof toolPermissionModeSchema>;
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type AgentStage = z.infer<typeof agentStageSchema>;
export type ToolActivity = z.infer<typeof toolActivitySchema>;
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type ChatPromptMessage = z.infer<typeof messageSchema>;
export type ToolApprovalDecisionInput = z.infer<typeof toolApprovalDecisionSchema>;
export type ToolApprovalRequest = Extract<AgentEvent, { type: 'tool-approval-requested' }>;

export const NODES = {
  planner: 'planner',
  quickAssist: 'quick-assist',
  executor: 'executor',
  summarizer: 'summarizer',
} as const;
