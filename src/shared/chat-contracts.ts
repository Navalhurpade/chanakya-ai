import { z } from 'zod';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  attachedFileSchema,
} from './attachment-contracts';

export const chatChannels = {
  sendMessage: 'chat:send-message',
  cancelRun: 'chat:cancel-run',
  decideToolApproval: 'chat:decide-tool-approval',
  answerUserQuestions: 'chat:answer-user-questions',
  setToolPermissionMode: 'chat:set-tool-permission-mode',
  event: 'chat:event',
} as const;

export const AGENT_MODE_SUGGESTION_QUESTION_ID = 'agent-mode-choice';

export const chatModeSchema = z.union([z.literal('ask'), z.literal('agent')]);
export const toolPermissionModeSchema = z.enum([
  'ask',
  'allow-conversation',
  'read-only',
]);

const messageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(200_000),
    attachments: z
      .array(attachedFileSchema)
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .optional(),
  })
  .superRefine(({ content, attachments }, context) => {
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
    model: z.string().trim().min(1).max(200).optional(),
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
            attachmentTotal +
            attachment.name.length +
            attachment.content.length,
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

export const setToolPermissionModeInputSchema = z.object({
  conversationId: conversationIdSchema,
  mode: toolPermissionModeSchema,
});

export const toolApprovalDecisionSchema = z.object({
  runId: z.string().uuid(),
  approvalId: z.string().min(1).max(256),
  decision: z.enum(['approved', 'denied']),
});

const userQuestionIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\w-]+$/);
const userQuestionOptionSchema = z.object({
  value: z.string().min(1).max(128),
  label: z.string().min(1).max(200),
});
const userQuestionBaseSchema = z.object({
  id: userQuestionIdSchema,
  prompt: z.string().min(1).max(500),
  description: z.string().max(1_000).optional(),
  required: z.boolean().default(true),
});
export const userQuestionSchema = z
  .discriminatedUnion('type', [
    userQuestionBaseSchema.extend({
      type: z.literal('single-choice'),
      options: z.array(userQuestionOptionSchema).min(2).max(12),
    }),
    userQuestionBaseSchema.extend({
      type: z.literal('multiple-choice'),
      options: z.array(userQuestionOptionSchema).min(2).max(12),
    }),
    userQuestionBaseSchema.extend({
      type: z.literal('text'),
      placeholder: z.string().max(200).optional(),
    }),
    userQuestionBaseSchema.extend({
      type: z.literal('yes-no'),
    }),
  ])
  .superRefine((question, context) => {
    if ('options' in question) {
      const optionValues = question.options.map((option) => option.value);
      if (new Set(optionValues).size !== optionValues.length) {
        context.addIssue({
          code: 'custom',
          message: 'Question option values must be unique.',
          path: ['options'],
        });
      }
    }
  });

export const userQuestionsSchema = z
  .array(userQuestionSchema)
  .min(1)
  .max(8)
  .superRefine((questions, context) => {
    const ids = questions.map((question) => question.id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: 'custom',
        message: 'Question IDs must be unique.',
      });
    }
  });

const userQuestionAnswerValueSchema = z.union([
  z.string().max(4_000),
  z.array(z.string().max(128)).max(12),
  z.boolean(),
]);
export const userQuestionAnswerSchema = z.object({
  questionId: userQuestionIdSchema,
  value: userQuestionAnswerValueSchema,
});
export const userQuestionAnswerInputSchema = z
  .object({
    runId: z.string().uuid(),
    requestId: z.string().min(1).max(256),
    answers: z.array(userQuestionAnswerSchema).max(8),
  })
  .superRefine(({ answers }, context) => {
    const ids = answers.map((answer) => answer.questionId);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: 'custom',
        message: 'Question answers must be unique.',
        path: ['answers'],
      });
    }
  });

export function areUserQuestionAnswersValid(
  questions: UserQuestion[],
  answers: UserQuestionAnswer[],
): boolean {
  const answersById = new Map(
    answers.map((answer) => [answer.questionId, answer.value]),
  );
  if (answersById.size !== answers.length) return false;
  if (
    answers.some(
      (answer) =>
        !questions.some((question) => question.id === answer.questionId),
    )
  ) {
    return false;
  }

  return questions.every((question) => {
    const answer = answersById.get(question.id);
    if (answer === undefined) return !question.required;

    switch (question.type) {
      case 'single-choice':
        return (
          typeof answer === 'string' &&
          question.options.some((option) => option.value === answer)
        );
      case 'multiple-choice':
        return (
          Array.isArray(answer) &&
          answer.length <= question.options.length &&
          new Set(answer).size === answer.length &&
          answer.every((value) =>
            question.options.some((option) => option.value === value),
          ) &&
          (!question.required || answer.length > 0)
        );
      case 'text':
        return (
          typeof answer === 'string' &&
          (!question.required || answer.trim().length > 0)
        );
      case 'yes-no':
        return typeof answer === 'boolean';
    }
  });
}

const eventBaseSchema = z.object({
  runId: z.string().uuid(),
  conversationId: conversationIdSchema,
  assistantMessageId: z.string().uuid(),
});

export const agentStageSchema = z.enum([
  'planning',
  'executing',
  'summarizing',
]);

export const toolActivitySchema = z.object({
  toolCallId: z.string().min(1).max(256),
  toolName: z.string().min(1).max(128),
  status: z.enum(['running', 'awaiting-approval', 'complete', 'error']),
  input: z.string().max(50_000),
  output: z.string().max(50_000).optional(),
  error: z.string().max(2_000).optional(),
  // Optional integration metadata so the renderer can attribute an execution to
  // the plugin/tool group that owns it. Native tools omit these fields.
  groupId: z.string().min(1).max(128).optional(),
  pluginName: z.string().min(1).max(160).optional(),
  displayName: z.string().min(1).max(160).optional(),
  iconUrl: z.string().max(512).optional(),
});

export const reasoningSegmentSchema = z.object({
  id: z.string().min(1).max(256),
  status: z.enum(['thinking', 'complete']),
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative().optional(),
  text: z.string().max(50_000).optional(),
});

export const toolGroupActivitySchema = z.object({
  groupId: z.string().min(1).max(128),
  pluginName: z.string().min(1).max(160),
  displayName: z.string().min(1).max(160),
  status: z.enum(['loading', 'loaded', 'active', 'error', 'unavailable']),
  iconUrl: z.string().max(512).optional(),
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
    type: z.literal('tool-group-activity'),
    activity: toolGroupActivitySchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('reasoning-activity'),
    activity: reasoningSegmentSchema,
  }),
  eventBaseSchema.extend({
    type: z.literal('agent-step-count'),
    stepCount: z.number().int().min(0).max(1_000),
  }),
  eventBaseSchema.extend({
    type: z.literal('tool-approval-requested'),
    approvalId: z.string().min(1).max(256),
    toolName: z.string().min(1).max(128),
    details: z.string().min(1).max(48_000),
  }),
  eventBaseSchema.extend({
    type: z.literal('user-question-requested'),
    requestId: z.string().min(1).max(256),
    questions: userQuestionsSchema,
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
export type SetToolPermissionModeInput = z.infer<
  typeof setToolPermissionModeInputSchema
>;
export type ChatMode = z.infer<typeof chatModeSchema>;
export type ToolPermissionMode = z.infer<typeof toolPermissionModeSchema>;
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type AgentStage = z.infer<typeof agentStageSchema>;
export type ToolActivity = z.infer<typeof toolActivitySchema>;
export type ToolGroupActivity = z.infer<typeof toolGroupActivitySchema>;
export type ReasoningSegment = z.infer<typeof reasoningSegmentSchema>;
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type ChatPromptMessage = z.infer<typeof messageSchema>;
export type ToolApprovalDecisionInput = z.infer<
  typeof toolApprovalDecisionSchema
>;
export type ToolApprovalRequest = Extract<
  AgentEvent,
  { type: 'tool-approval-requested' }
>;
export type UserQuestion = z.infer<typeof userQuestionSchema>;
export type UserQuestionAnswerValue = z.infer<
  typeof userQuestionAnswerValueSchema
>;
export type UserQuestionAnswer = z.infer<typeof userQuestionAnswerSchema>;
export type UserQuestionAnswerInput = z.infer<
  typeof userQuestionAnswerInputSchema
>;
export type UserQuestionRequest = Extract<
  AgentEvent,
  { type: 'user-question-requested' }
>;

export const NODES = {
  ask: 'ask',
  executor: 'executor',
} as const;
